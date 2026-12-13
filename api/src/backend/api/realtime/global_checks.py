"""Global management-event checks. Keep resource identity, never raw policy or DNS values."""

import hashlib
import json
import re

from .scoped import inline_outcome

CHECKS = {
    "CreateRole": "ostya_iam_role_trust_bound",
    "DeleteRole": "ostya_iam_role_removed",
    "DeleteRolePolicy": "ostya_iam_inline_policy_removed",
    "CreatePolicy": "iam_policy_no_administrative_privileges",
    "UpdatePolicy": "ostya_organizations_policy_state",
    "AttachPolicy": "ostya_organizations_policy_attachment",
    "DetachPolicy": "ostya_organizations_policy_attachment",
    "ChangeResourceRecordSets": "ostya_route53_record_change",
}
ORG = {"UpdatePolicy", "AttachPolicy", "DetachPolicy"}
DNS = "ChangeResourceRecordSets"


def valid(pattern, value):
    return isinstance(value, str) and bool(re.fullmatch(pattern, value))


def fingerprint(value):
    return hashlib.sha256(
        json.dumps(value, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()


def record_key(row):
    name = row.get("name", row.get("Name", ""))
    kind = row.get("type", row.get("Type"))
    label = row.get("setIdentifier", row.get("SetIdentifier", ""))
    if (
        not valid(r"[a-zA-Z0-9*_.\\-]{1,254}", name)
        or not valid(r"[A-Z0-9]{1,16}", kind)
        or not isinstance(label, str)
        or len(label) > 128
    ):
        raise ValueError("scope")
    return [name.lower().rstrip(".") + ".", kind, label]


def resolve(op, account, request, response, raw):
    if not isinstance(request, dict):
        return []
    role = request.get("roleName")
    if op in {"CreateRole", "DeleteRole", "DeleteRolePolicy"}:
        if not valid(r"[\w+=,.@-]{1,64}", role):
            return []
        if op == "CreateRole":
            info = response.get("role") or {}
            if (
                info.get("roleName") == role
                and valid(r"AROA[A-Z0-9]{12,24}", info.get("roleId"))
                and valid(
                    f"arn:aws:iam::{account}:role/(?:[^/]+/)*{re.escape(role)}",
                    info.get("arn"),
                )
            ):
                return [role + "/" + info["roleId"]]
            return []
        if not valid(r"[A-Za-z0-9-]{10,80}", raw.get("requestID")):
            return []
        if op == "DeleteRolePolicy":
            policy = request.get("policyName")
            return (
                [f"{account}/role/{role}/policy/{policy}"]
                if valid(r"[\w+=,.@-]{1,128}", policy)
                else []
            )
        return [role]
    if op == "CreatePolicy":
        info = response.get("policy") or {}
        name = request.get("policyName")
        arn = info.get("arn")
        if (
            valid(r"[\w+=,.@-]{1,128}", name)
            and info.get("policyName") == name
            and valid(
                f"arn:aws:iam::{account}:policy/(?:[^/]+/)*{re.escape(name)}", arn
            )
        ):
            return [arn]
        return []
    if op in ORG:
        policy = request.get("policyId")
        if not valid(r"p-[A-Za-z0-9_]{8,128}", policy):
            return []
        if op == "UpdatePolicy":
            summary = (response.get("policy") or {}).get("policySummary") or {}
            if summary.get("id") != policy or not valid("[A-Z_]+", summary.get("type")):
                return []
            changes = {
                k: request[k]
                for k in ("name", "description", "content")
                if k in request
            }
            if not changes or not all(isinstance(v, str) for v in changes.values()):
                return []
            if "content" in changes:
                changes["content"] = json.loads(changes["content"])
            return [
                policy
                + "/type/"
                + summary["type"]
                + "/"
                + ",".join(sorted(changes))
                + "/"
                + fingerprint(changes)
            ]
        target = request.get("targetId")
        return (
            [policy + "/target/" + target]
            if valid(
                r"\d{12}|r-[a-z0-9]{4,32}|ou-[a-z0-9]{4,32}-[a-z0-9]{8,32}", target
            )
            else []
        )
    if op == DNS:
        zone = request.get("hostedZoneId", "").removeprefix("/hostedzone/")
        change = (
            (response.get("changeInfo") or {}).get("id", "").removeprefix("/change/")
        )
        rows = (request.get("changeBatch") or {}).get("changes")
        if not (
            valid("Z[A-Z0-9]{1,32}", zone)
            and valid("C[A-Z0-9]{1,32}", change)
            and isinstance(rows, list)
            and 1 <= len(rows) <= 1000
        ):
            return []
        result = {}
        for item in rows:
            action = item.get("action")
            if action not in ("CREATE", "UPSERT", "DELETE"):
                return []
            name, kind, label = record_key(item.get("resourceRecordSet", {}))
            key = json.dumps([zone, name, kind, label], separators=(",", ":"))
            if key in result and not (result[key] == "DELETE" and action == "CREATE"):
                return []
            result[key] = action
        return [
            json.dumps([*json.loads(k), change, v], separators=(",", ":"))
            for k, v in result.items()
        ]
    return []


def assess(op, account, target, obs):
    """Validate evidence supplied by the account-bound reader, including negative checks."""
    if (
        not isinstance(obs, dict)
        or obs.get("account") != account
        or obs.get("target") != target
    ):
        raise ValueError("unproved_resource")
    if op == "CreatePolicy":
        if obs.get("arn") == target and obs.get("version") == "v1":
            return inline_outcome(obs.get("document"))
    elif op == "CreateRole":
        role, rid = target.split("/")
        doc = obs.get("trust")
        if obs.get("id") == rid and obs.get("role") == role and isinstance(doc, dict):
            stmts = doc.get("Statement")
            if isinstance(stmts, dict):
                stmts = [stmts]
            if (
                isinstance(stmts, list)
                and stmts
                and all(
                    isinstance(s, dict)
                    and s.get("Effect") in ("Allow", "Deny")
                    and s.get("Principal")
                    for s in stmts
                )
            ):
                for s in stmts:
                    principal = s["Principal"]
                    if s["Effect"] == "Allow" and (
                        principal == "*"
                        or isinstance(principal, dict)
                        and any(
                            p == "*" or isinstance(p, list) and "*" in p
                            for p in principal.values()
                        )
                    ):
                        return "FAIL"
                return "PASS"
    elif op in {"DeleteRole", "DeleteRolePolicy"}:
        if (
            obs.get("confirmed_absent") is True
            and obs.get("prior_target") == target
            and obs.get("prior_id")
            and obs.get("same_identity") is True
        ):
            return "PASS"
    elif op in ORG:
        policy, kind, key, *expected = target.split("/")
        attached = obs.get("targets")
        if (
            obs.get("policy") == policy
            and valid("[A-Z_]+", obs.get("type"))
            and obs.get("complete") is True
            and isinstance(attached, list)
            and all(isinstance(x, str) and x for x in attached)
        ):
            if op == "UpdatePolicy":
                if (
                    kind == "type"
                    and obs["type"] == key
                    and len(expected) == 2
                    and obs.get("change_hash") == expected[1]
                ):
                    return "PASS"
            elif kind == "target" and (key in attached) == (op == "AttachPolicy"):
                return "PASS"
    elif op == DNS:
        zone, name, kind, label, change, action = json.loads(target)
        if (
            obs.get("zone") == zone
            and obs.get("change") == change
            and obs.get("status") == "INSYNC"
            and obs.get("key") == [name, kind, label]
            and obs.get("complete") is True
            and obs.get("present") is (action != "DELETE")
        ):
            return "PASS"
    raise ValueError("unproved_resource")


def observe(session, account, op, target, prior=None):
    """The caller has already checked the monitor identity. Limit every read to its scope."""
    from botocore.exceptions import ClientError

    evidence = {"account": account, "target": target}

    def client(name):
        return session.client(name, region_name="us-east-1")

    if op in ORG:
        policy, mode, key, *changes = target.split("/")
        org = client("organizations")
        described = org.describe_policy(PolicyId=policy)["Policy"]
        spec = described["PolicySummary"]
        if spec["Id"] != policy or not spec.get("Arn", "").startswith(
            f"arn:aws:organizations::{account}:policy/"
        ):
            raise ValueError("policy_owner")
        entries = []
        args = {"PolicyId": policy}
        for _ in range(20):
            page = org.list_targets_for_policy(**args)
            entries.extend(v["TargetId"] for v in page["Targets"])
            if not page.get("NextToken"):
                break
            args["NextToken"] = page["NextToken"]
        else:
            raise ValueError("incomplete_targets")
        evidence.update(
            policy=policy,
            type=spec["Type"],
            targets=sorted(set(entries)),
            complete=True,
        )
        if mode == "type":
            actual = {
                k: json.loads(described["Content"])
                if k == "content"
                else spec[k.capitalize()]
                for k in changes[0].split(",")
            }
            evidence["change_hash"] = fingerprint(actual)
    elif op == DNS:
        zone, name, kind, label, change, action = json.loads(target)
        dns = client("route53")
        state = dns.get_change(Id=change)["ChangeInfo"]
        args = {
            "HostedZoneId": zone,
            "StartRecordName": name,
            "StartRecordType": kind,
            "MaxItems": "1",
        }
        if label:
            args["StartRecordIdentifier"] = label
        records = dns.list_resource_record_sets(**args)
        rows = records["ResourceRecordSets"]
        if not rows and records.get("IsTruncated"):
            raise ValueError("incomplete_records")
        evidence.update(
            zone=zone,
            change=state["Id"].removeprefix("/change/"),
            key=[name, kind, label],
            status=state["Status"],
            present=any(record_key(r) == [name, kind, label] for r in rows),
            complete=True,
        )
    elif op == "CreatePolicy":
        iam = client("iam")
        policy = iam.get_policy(PolicyArn=target)["Policy"]
        version = iam.get_policy_version(
            PolicyArn=target, VersionId=policy["DefaultVersionId"]
        )["PolicyVersion"]
        if not version["IsDefaultVersion"]:
            raise ValueError("stale_policy")
        evidence.update(
            arn=policy["Arn"],
            document=version["Document"],
            version=version["VersionId"],
        )
    elif op == "CreateRole":
        role = client("iam").get_role(RoleName=target.split("/")[0])["Role"]
        evidence.update(
            role=role["RoleName"],
            id=role["RoleId"],
            trust=role["AssumeRolePolicyDocument"],
        )
    else:
        # Absence by itself cannot establish that the intended object was removed.
        if (
            not prior
            or prior["account"] != account
            or prior["target"] != target
            or not prior.get("id")
        ):
            raise ValueError("prior_required")
        iam = client("iam")
        if op == "DeleteRole":
            try:
                iam.get_role(RoleName=target)
            except ClientError as exc:
                if exc.response["Error"]["Code"] != "NoSuchEntity":
                    raise
            else:
                raise ValueError("role_present")
            page = iam.list_roles(PathPrefix=prior["path"], MaxItems=1000)
            if page.get("IsTruncated") or any(
                r["RoleId"] == prior["id"] or r["RoleName"] == target
                for r in page["Roles"]
            ):
                raise ValueError("unresolved_delete")
        elif op == "DeleteRolePolicy":
            role, policy = target.split("/")[2::2]
            obj = iam.get_role(RoleName=role)["Role"]
            page = iam.list_role_policies(RoleName=role)
            if (
                obj["RoleId"] != prior["id"]
                or page["IsTruncated"]
                or policy in page["PolicyNames"]
            ):
                raise ValueError("unresolved_delete")
        else:
            raise ValueError("unknown_check")
        evidence.update(
            confirmed_absent=True,
            prior_target=prior["target"],
            prior_id=prior["id"],
            same_identity=True,
        )
    return evidence
