"""Version-bound S3 artifacts and idempotent Fargate execution."""

import hashlib
import json
import os
from contextlib import closing
from dataclasses import dataclass

import boto3
from architecture_evidence.agent_storage import attempt_credentials
from botocore.config import Config
from botocore.exceptions import ClientError

_LIMIT = 384 * 1024
_GRANT_SECONDS = 600


@dataclass(frozen=True, slots=True)
class Settings:
    region: str
    bucket: str
    role: str
    cluster: str
    subnet: str
    security_group: str
    editor: str
    validator: str
    image_digest: str


def settings():
    data = [
        os.getenv("OSTYA_REMEDIATION_" + name, "")
        for name in (
            "REGION",
            "BUCKET",
            "CONTROLLER_ROLE",
            "CLUSTER",
            "SUBNET",
            "SECURITY_GROUP",
            "EDITOR",
            "VALIDATOR",
            "IMAGE_DIGEST",
        )
    ]
    return Settings(*data) if all(data) else None


def encode_json(value):
    return json.dumps(
        value, sort_keys=True, ensure_ascii=False, allow_nan=False
    ).encode("utf-8")


def prefix(job):
    return f"remediation/{job.tenant_id}/{job.pk}/{job.attempt_id}/"


def task_token(job, phase):
    return hashlib.sha256(f"{job.attempt_id}/{phase}".encode()).hexdigest()


class RemediationTransport:
    def __init__(self, config, job):
        self.config = config
        controls = Config(
            connect_timeout=4, read_timeout=8, retries={"max_attempts": 1}
        )
        credentials = attempt_credentials(
            boto3.client("sts", region_name=config.region, config=controls),
            config.role,
            config.bucket,
            "remediation",
            job,
        )
        session = boto3.Session(
            aws_access_key_id=credentials["AccessKeyId"],
            aws_secret_access_key=credentials["SecretAccessKey"],
            aws_session_token=credentials["SessionToken"],
            region_name=config.region,
        )
        self.s3 = session.client(
            "s3",
            config=controls.merge(
                Config(signature_version="s3v4", s3={"addressing_style": "virtual"})
            ),
        )
        self.ecs = session.client("ecs", config=controls)

    def _object(self, job, name):
        return {"Bucket": self.config.bucket, "Key": prefix(job) + name}

    def read(self, job, name, version=None):
        opts = self._object(job, name)
        if version is not None:
            opts["VersionId"] = version
        result = self.s3.get_object(**opts)
        with closing(result["Body"]) as body:
            value = body.read(_LIMIT + 1)
        if not result.get("VersionId") or len(value) > _LIMIT:
            raise ValueError("Invalid artifact version or size")
        return value, result["VersionId"]

    def write_once(self, job, name, value, *, existing_is_input=False):
        if len(value) > _LIMIT:
            raise ValueError("Artifact exceeds budget")
        try:
            result = self.s3.put_object(
                **self._object(job, name),
                Body=value,
                ContentType="application/json",
                IfNoneMatch="*",
            )
        except ClientError as error:
            if error.response["Error"]["Code"] not in ("PreconditionFailed", "412"):
                raise
            existing, version = self.read(job, name)
            if not existing_is_input and existing != value:
                raise ValueError(
                    "Artifact does not match the existing attempt"
                ) from None
            return version
        if not result.get("VersionId"):
            raise ValueError("Versioned artifacts are required")
        return result["VersionId"]

    def get_url(self, job, name, version):
        return self.s3.generate_presigned_url(
            "get_object",
            Params={**self._object(job, name), "VersionId": version},
            ExpiresIn=_GRANT_SECONDS,
        )

    def put_url(self, job, name):
        return self.s3.generate_presigned_url(
            "put_object",
            Params={**self._object(job, name), "IfNoneMatch": "*"},
            ExpiresIn=_GRANT_SECONDS,
        )

    def run(self, job, phase, url):
        key = task_token(job, phase)
        result = self.ecs.run_task(
            cluster=self.config.cluster,
            taskDefinition=getattr(self.config, phase),
            launchType="FARGATE",
            clientToken=key,
            startedBy=key[:32],
            count=1,
            networkConfiguration={
                "awsvpcConfiguration": {
                    "assignPublicIp": "ENABLED",
                    "subnets": [self.config.subnet],
                    "securityGroups": [self.config.security_group],
                }
            },
            overrides={
                "containerOverrides": [
                    {
                        "name": "worker",
                        "environment": [
                            {"name": "OSTYA_REMEDIATION_MANIFEST", "value": url}
                        ],
                    }
                ]
            },
        )
        tasks = result.get("tasks", [])
        if len(tasks) != 1 or result.get("failures"):
            raise ValueError("Fargate did not admit the task")
        return tasks[0]["taskArn"]

    def describe(self, task):
        result = self.ecs.describe_tasks(cluster=self.config.cluster, tasks=[task])
        return next(iter(result.get("tasks", [])), None)

    def active_tasks(self, job, phase):
        result = self.ecs.list_tasks(
            cluster=self.config.cluster, startedBy=task_token(job, phase)[:32]
        )
        return result["taskArns"]

    def stop(self, task):
        self.ecs.stop_task(
            cluster=self.config.cluster, task=task, reason="Ostya pilot task cancelled"
        )
