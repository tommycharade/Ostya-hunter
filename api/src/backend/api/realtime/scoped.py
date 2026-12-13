"""Bind individual AWS reads to the exact CloudTrail resource without storing responses."""

import re

KEY_CHANGES = frozenset({"EnableKey", "DisableKey"})
SCOPED_CHANGES = KEY_CHANGES | {"UpdateWebACL", "PutRolePolicy"}
_UUID = r"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}"
_KEY = re.compile(rf"(?:{_UUID}|mrk-[0-9a-f]{{32}})")
_ACL_NAME = re.compile(r"[a-zA-Z0-9_-]{1,128}")


def target_for(name, account, region, request, response):
    """Require a single, canonical target before dispatching any scoped read."""
    if not isinstance(request, dict):
        return None
    if name in KEY_CHANGES:
        # Modern key state events carry an ARN in the response, even for ID input.
        key = request.get("keyId")
        prefix = f"arn:aws:kms:{region}:{account}:key/"
        if isinstance(key, str):
            key_id = key.removeprefix(prefix)
            if _KEY.fullmatch(key_id) and response.get("keyId") == prefix + key_id:
                return prefix + key_id
    if name == "PutRolePolicy" and region == "us-east-1":
        role, policy = request.get("roleName"), request.get("policyName")
        if (
            isinstance(role, str)
            and re.fullmatch(r"[a-zA-Z0-9_+=,.@-]{1,64}", role)
            and isinstance(policy, str)
            and re.fullmatch(r"[a-zA-Z0-9_+=,.@-]{1,128}", policy)
        ):
            # IAM inline policies have no independent ARN.
            return f"{account}/role/{role}/policy/{policy}"
    if name == "UpdateWebACL" and region == "us-east-1":
        acl, identifier = request.get("name"), request.get("id")
        if (
            request.get("scope") == "CLOUDFRONT"
            and isinstance(acl, str)
            and _ACL_NAME.fullmatch(acl)
            and isinstance(identifier, str)
            and re.fullmatch(_UUID, identifier)
        ):
            return f"arn:aws:wafv2:{region}:{account}:global/webacl/{acl}/{identifier}"
    return None


def verify_observation(name, account, region, targets, observation, outcome):
    """Reject missing, inconsistent or unrelated evidence from a trusted worker."""
    if not isinstance(observation, dict) or len(targets) != 1:
        raise ValueError("unproved_resource")
    target = targets[0]
    if name in KEY_CHANGES:
        key_id = observation.get("KeyId")
        enabled = name == "EnableKey"
        if (
            observation.get("AWSAccountId") == account
            and observation.get("KeyManager") == "CUSTOMER"
            and isinstance(key_id, str)
            and _KEY.fullmatch(key_id)
            and target
            == observation.get("Arn")
            == f"arn:aws:kms:{region}:{account}:key/{key_id}"
            and observation.get("Enabled") is enabled
            and observation.get("KeyState") == ("Enabled" if enabled else "Disabled")
            and outcome == ("PASS" if enabled else "FAIL")
        ):
            return
    if name == "PutRolePolicy":
        expected = target_for(
            name,
            account,
            region,
            {
                "roleName": observation.get("RoleName"),
                "policyName": observation.get("PolicyName"),
            },
            {},
        )
        if (
            expected
            and expected == target
            and observation.get("Account") == account
            and outcome == inline_outcome(observation.get("PolicyDocument"))
        ):
            return
    if name == "UpdateWebACL":
        expected = target_for(
            name,
            account,
            region,
            {
                "scope": "CLOUDFRONT",
                "name": observation.get("Name"),
                "id": observation.get("Id"),
            },
            {},
        )
        rules = observation.get("Rules")
        if (
            expected
            and observation.get("ARN") == target == expected
            and isinstance(rules, list)
            and all(
                isinstance(rule, dict)
                and isinstance(rule.get("Name"), str)
                and rule["Name"].strip()
                for rule in rules
            )
            and outcome == ("PASS" if rules else "FAIL")
        ):
            return
    raise ValueError("unproved_resource")


def activity_success(name, account, response):
    """Require positive evidence of session issuance or console sign-in."""
    if name == "ConsoleLogin":
        return response.get("ConsoleLogin") == "Success"
    if name == "AssumeRole":
        identity, path = response.get("assumedRoleUser"), r"assumed-role/[^/]+/[^/]+"
    elif name == "GetFederationToken":
        identity, path = response.get("federatedUser"), r"federated-user/[^/]+"
    else:
        return False
    return (
        isinstance(identity, dict)
        and isinstance(identity.get("arn"), str)
        and bool(re.fullmatch(f"arn:aws:sts::{account}:{path}", identity["arn"]))
    )


def inline_outcome(document):
    """Recheck the exact policy using the same Prowler predicate as the IAM check."""
    from prowler.providers.aws.services.iam.lib.policy import check_admin_access

    statements = document.get("Statement") if isinstance(document, dict) else None
    if isinstance(statements, dict):
        statements = [statements]
    if not isinstance(statements, list) or not statements:
        raise ValueError("unproved_resource")
    for statement in statements:
        if not isinstance(statement, dict) or statement.get("Effect") not in (
            "Allow",
            "Deny",
        ):
            raise ValueError("unproved_resource")
        for direct, inverse in [("Action", "NotAction"), ("Resource", "NotResource")]:
            if (direct in statement) == (inverse in statement):
                raise ValueError("unproved_resource")
            value = statement.get(direct, statement.get(inverse))
            if isinstance(value, str):
                value = [value]
            if (
                not isinstance(value, list)
                or not value
                or not all(isinstance(v, str) and v.strip() for v in value)
            ):
                raise ValueError("unproved_resource")
    return "FAIL" if check_admin_access(document) else "PASS"
