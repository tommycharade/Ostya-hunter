"""Project ELB listeners, target groups and registrations as configuration."""

import re

_SERVICE = "elbv2"
_PROTOCOLS = {
    "HTTP",
    "HTTPS",
    "TCP",
    "TLS",
    "UDP",
    "TCP_UDP",
    "GENEVE",
    "QUIC",
    "TCP_QUIC",
}
_INSTANCE = re.compile(r"i-[0-9a-f]{8,17}")


def _forward_targets(actions):
    for index, action in enumerate(actions):
        if action.get("Type") != "forward":
            continue
        groups = action.get("ForwardConfig", {}).get("TargetGroups") or []
        if not groups and action.get("TargetGroupArn"):
            groups = [{"TargetGroupArn": action["TargetGroupArn"]}]
        for registered in groups:
            yield index + 1, registered.get("TargetGroupArn"), registered.get("Weight")


def _register_target(region, read, target_group, target):
    native_id = target.get("Id")
    if not isinstance(native_id, str):
        region.gap(read, "unsupported-configuration", target_group)
        return
    port = target.get("Port")
    settings = {"port": port} if type(port) is int and 1 <= port <= 65535 else None
    qualifier = f"registration/{port}" if settings else "registration"
    if _INSTANCE.fullmatch(native_id):
        node = region.resources.get(native_id)
        if node and region.by_id[node]["kind"] == "instance":
            region.binding(read, target_group, node, "request", qualifier, settings)
            return
    region.join(read, target_group, native_id, "request", qualifier, settings)


def _listener_bindings(
    region, read, load_balancer, listener, rule, actions, target_groups
):
    listener_arn = listener.get("ListenerArn")
    if not region.scoped_arn(listener_arn):
        region.gap(read, "unresolved-target", load_balancer)
        return
    for order, group_arn, weight in _forward_targets(actions):
        target = region.resource(read, group_arn, _SERVICE, "target-group")
        if not target:
            continue
        target_groups[group_arn] = target
        settings = {}
        protocol = listener.get("Protocol")
        if protocol in _PROTOCOLS:
            settings["protocol"] = protocol
        port = listener.get("Port")
        if type(port) is int and 1 <= port <= 65535:
            settings["port"] = port
        if type(weight) is int and 0 <= weight <= 999:
            settings["weight"] = weight
        rule_id = rule.get("RuleArn") if rule else "default"
        if rule and not region.scoped_arn(rule_id):
            region.gap(read, "unresolved-target", load_balancer)
            continue
        qualifier = f"listener/{listener_arn}/rule/{rule_id}/forward/{order}"
        priority = rule.get("Priority", "") if rule else ""
        if isinstance(priority, str) and priority.isdecimal() and len(priority) <= 5:
            settings["priority"] = int(priority)
        region.binding(read, load_balancer, target, "request", qualifier, settings)


def _capture_registered_targets(region, target_groups):
    for arn, target_group in target_groups.items():
        read, records = region.read(
            _SERVICE,
            "describe_target_health",
            "TargetHealthDescriptions",
            scope=arn,
            paginated=False,
            TargetGroupArn=arn,
        )
        for row in records:
            _register_target(region, read, target_group, row.get("Target", {}))


def _capture_listener_certificates(region, read, load_balancer, listener):
    for row in listener.get("Certificates", []):
        arn = row.get("CertificateArn")
        if (
            region.scoped_arn(arn)
            and arn.split(":")[2] == "acm"
            and (cert := region.resource(read, arn, "acm", "certificate"))
        ):
            region.binding(
                read, load_balancer, cert, "configuration", "listener-certificate"
            )
        else:
            region.gap(read, "unresolved-target", load_balancer)


def capture_load_balancers(region):
    read, rows = region.read(_SERVICE, "describe_load_balancers", "LoadBalancers")
    target_groups = {}
    for row in rows:
        arn = row.get("LoadBalancerArn")
        load_balancer = region.resource(read, arn, _SERVICE, "load-balancer")
        if load_balancer is None:
            continue
        subnet_ids = [
            zone["SubnetId"]
            for zone in row.get("AvailabilityZones", [])
            if zone.get("SubnetId")
        ]
        region.place(read, load_balancer, row.get("VpcId"), subnet_ids)
        region.security_groups(load_balancer, row.get("SecurityGroups", []))
        region.configured_hostname(read, load_balancer, row.get("DNSName"))
        listeners_read, listeners = region.read(
            _SERVICE,
            "describe_listeners",
            "Listeners",
            scope=arn,
            LoadBalancerArn=arn,
        )
        for listener in listeners:
            _listener_bindings(
                region,
                listeners_read,
                load_balancer,
                listener,
                None,
                listener.get("DefaultActions", []),
                target_groups,
            )
            _capture_listener_certificates(
                region, listeners_read, load_balancer, listener
            )
            if row.get("Type") != "application" or not listener.get("ListenerArn"):
                continue
            rules_read, rules = region.read(
                _SERVICE,
                "describe_rules",
                "Rules",
                scope=listener["ListenerArn"],
                ListenerArn=listener["ListenerArn"],
            )
            for rule in rules:
                if not rule.get("IsDefault"):
                    _listener_bindings(
                        region,
                        rules_read,
                        load_balancer,
                        listener,
                        rule,
                        rule.get("Actions", []),
                        target_groups,
                    )
    _capture_registered_targets(region, target_groups)
