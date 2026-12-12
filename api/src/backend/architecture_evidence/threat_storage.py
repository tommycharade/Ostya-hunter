"""Object-specific grants and the SQS transport for threat assessment attempts."""

import json
import os

import boto3
from architecture_evidence.agent_storage import attempt_credentials
from architecture_evidence.contract import canonical_bytes
from architecture_evidence.threat_projection import MAX_RESULT_BYTES
from botocore.config import Config
from botocore.exceptions import ClientError

REGION = "eu-west-2"
ARTIFACT_LIMIT = MAX_RESULT_BYTES + 16 * 1024


def transport_config():
    return (
        os.getenv("OSTYA_AGENT_ARTIFACT_BUCKET", ""),
        os.getenv("OSTYA_THREAT_QUEUE_URL", ""),
        os.getenv("OSTYA_AGENT_CONTROLLER_ROLE_ARN", ""),
    )


class ThreatStorage:
    def __init__(self, job):
        self.bucket, self.queue, role = transport_config()
        config = Config(
            connect_timeout=2,
            read_timeout=4,
            retries={"total_max_attempts": 1},
            signature_version="s3v4",
            s3={"addressing_style": "virtual"},
        )
        session = boto3.Session(region_name=REGION)
        assumed = attempt_credentials(
            session.client("sts", config=config), role, self.bucket, "jobs", job
        )
        session = boto3.Session(
            region_name=REGION,
            aws_access_key_id=assumed["AccessKeyId"],
            aws_secret_access_key=assumed["SecretAccessKey"],
            aws_session_token=assumed["SessionToken"],
        )
        self.s3 = session.client("s3", config=config)
        self.sqs = session.client("sqs", config=config)

    @staticmethod
    def prefix(job):
        return f"jobs/{job.tenant_id}/{job.pk}/{job.attempt_id}"

    def put(self, job, name, value, *, once=True):
        key = f"{self.prefix(job)}/{name}.json"
        try:
            response = self.s3.put_object(
                Bucket=self.bucket,
                Key=key,
                Body=canonical_bytes(value),
                ContentType="application/json",
                **({"IfNoneMatch": "*"} if once else {}),
            )
            return response["VersionId"]
        except ClientError as error:
            if once and error.response["ResponseMetadata"]["HTTPStatusCode"] == 412:
                return self.s3.head_object(Bucket=self.bucket, Key=key)["VersionId"]
            raise

    def read(self, job, name, version=None):
        key = f"{self.prefix(job)}/{name}.json"
        if version is None and not any(
            item["Key"] == key
            for item in self.s3.list_objects_v2(
                Bucket=self.bucket, Prefix=key, MaxKeys=1
            ).get("Contents", [])
        ):
            return None
        try:
            response = self.s3.get_object(
                Bucket=self.bucket,
                Key=key,
                **({"VersionId": version} if version else {}),
            )
        except ClientError as error:
            if error.response["ResponseMetadata"]["HTTPStatusCode"] == 404:
                return None
            raise
        with response["Body"] as body:
            raw = body.read(ARTIFACT_LIMIT + 1)
        if len(raw) > ARTIFACT_LIMIT:
            raise ValueError("Agent artifact exceeds its size limit.")
        return json.loads(raw)

    def _grant(self, job, name, *, put=False, version=None, ttl=360):
        return self.s3.generate_presigned_url(
            "put_object" if put else "get_object",
            Params={
                "Bucket": self.bucket,
                "Key": f"{self.prefix(job)}/{name}.json",
                **(
                    {"ContentType": "application/json", "IfNoneMatch": "*"}
                    if put
                    else {}
                ),
                **({"VersionId": version} if version else {}),
            },
            ExpiresIn=ttl,
        )

    def dispatch(self, job):
        version = self.put(job, "input", job.projection)
        self.put(job, "control", {"cancelled": False})
        return self.sqs.send_message(
            QueueUrl=self.queue,
            MessageBody=canonical_bytes(
                {
                    "version": 1,
                    "prefix": self.prefix(job),
                    "deadline": int(job.deadline_at.timestamp()),
                    "inputDigest": job.input_digest,
                    "grants": {
                        "input": self._grant(job, "input", version=version),
                        "control": self._grant(job, "control"),
                        "claim": self._grant(job, "claim", put=True),
                        "candidate": self._grant(job, "candidate", put=True),
                    },
                }
            ).decode(),
        )["MessageId"]
