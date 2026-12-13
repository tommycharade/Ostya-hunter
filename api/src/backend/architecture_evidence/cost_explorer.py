"""Exact, bounded comparisons of closed AWS billing months or month-to-date windows."""

import re
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal, localcontext

KEY = "cloud_cost_analyst"
MODE = "account_cost_comparison"
METRICS = ("UnblendedCost", "AmortizedCost")
MAX_PAGES = 4
MAX_SERVICES = 300
ZERO = Decimal(0)


class CostError(ValueError):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


def _month_number(year, month):
    return year * 12 + month - 1


def _first_of_month(number):
    year, month = divmod(number, 12)
    return date(year, month + 1, 1).isoformat()


def month_to_date_periods(*, today=None):
    """Freeze both windows at admission. Cost Explorer excludes the end date."""
    today = today or datetime.now(UTC).date()
    current = today.replace(day=1)
    prior = (current - timedelta(days=1)).replace(day=1)
    previous_end = min(current, prior + timedelta(days=today.day))
    return [
        {"Start": prior.isoformat(), "End": previous_end.isoformat()},
        {"Start": current.isoformat(), "End": (today + timedelta(days=1)).isoformat()},
    ]


def comparison_months(baseline, comparison, *, today=None):
    today = today or datetime.now(UTC).date()
    current = _month_number(today.year, today.month)
    months = []
    for value in (baseline, comparison):
        if not isinstance(value, str) or not re.fullmatch(
            r"\d{4}-(?:0[1-9]|1[0-2])", value
        ):
            raise CostError("cost-invalid-period")
        year, month = map(int, value.split("-"))
        months.append(_month_number(year, month))
    if not current - 12 <= months[0] < months[1] < current:
        raise CostError("cost-invalid-period")
    return [
        {"Start": _first_of_month(number), "End": _first_of_month(number + 1)}
        for number in months
    ]


def _read_page(response, period):
    results = response["ResultsByTime"]
    if not results:
        raise CostError("cost-data-unavailable")
    if len(results) != 1 or results[0]["TimePeriod"] != period:
        raise CostError("cost-invalid-source")
    entry = results[0]
    if type(entry["Estimated"]) is not bool:
        raise CostError("cost-invalid-source")
    request_id = response["ResponseMetadata"]["RequestId"]
    if not isinstance(request_id, str) or not 1 <= len(request_id) <= 128:
        raise CostError("cost-invalid-source")
    return entry, request_id


def _amount(metrics, key):
    entry = metrics.get(key)
    if entry is None:
        raise CostError("cost-data-unavailable")
    amount, unit = entry["Amount"], entry["Unit"]
    if not isinstance(amount, str) or not re.fullmatch(
        r"-?\d{1,24}(?:\.\d{1,24})?", amount
    ):
        raise CostError("cost-invalid-source")
    if not isinstance(unit, str) or not re.fullmatch(r"[A-Z]{3}", unit):
        raise CostError("cost-invalid-source")
    return Decimal(amount), unit


def _grouped(client, params, metric, *, dimension="SERVICE"):
    services, units, request_ids = {}, set(), []
    estimated = False
    token = None
    seen_tokens = set()
    for _ in range(MAX_PAGES):
        response = client.get_cost_and_usage(
            **params,
            GroupBy=[{"Type": "DIMENSION", "Key": dimension}],
            **({"NextPageToken": token} if token else {}),
        )
        entry, aws_id = _read_page(response, params["TimePeriod"])
        request_ids.append(aws_id)
        estimated = estimated or entry["Estimated"]
        groups = entry["Groups"]
        if not isinstance(groups, list):
            raise CostError("cost-invalid-source")
        for group in groups:
            keys = group["Keys"]
            if not isinstance(keys, list) or len(keys) != 1:
                raise CostError("cost-invalid-source")
            service = keys[0]
            if (
                not isinstance(service, str)
                or len(service) > 160
                or (service and not service.isprintable())
                or service in services
            ):
                raise CostError("cost-invalid-source")
            amount, unit = _amount(group["Metrics"], metric)
            services[service] = amount
            units.add(unit)
            if len(services) > MAX_SERVICES:
                raise CostError("cost-query-limit")
        token = response.get("NextPageToken")
        if not token:
            return services, units, estimated, request_ids
        if not isinstance(token, str) or len(token) > 8192 or token in seen_tokens:
            raise CostError("cost-invalid-source")
        seen_tokens.add(token)
    raise CostError("cost-query-limit")


def _period(client, params, metric):
    services, units, estimated, request_ids = _grouped(client, params, metric)
    response = client.get_cost_and_usage(**params)
    entry, total_id = _read_page(response, params["TimePeriod"])
    if response.get("NextPageToken") or entry.get("Groups"):
        raise CostError("cost-invalid-source")
    total, unit = _amount(entry["Total"], metric)
    if units - {unit}:
        raise CostError("cost-mixed-units")
    if sum(services.values(), ZERO) != total:
        raise CostError("cost-unreconciled")
    return (
        services,
        unit,
        total,
        {
            "start": params["TimePeriod"]["Start"],
            "end_exclusive": params["TimePeriod"]["End"],
            "total": format(total, "f"),
            "estimated": estimated or entry["Estimated"],
            "reconciled": True,
            "grouped_request_ids": request_ids,
            "total_request_id": total_id,
        },
    )


def verify_cost_access(client, account):
    today = datetime.now(UTC).date()
    current = _month_number(today.year, today.month)
    period = {"Start": _first_of_month(current - 1), "End": _first_of_month(current)}
    response = client.get_cost_and_usage(
        TimePeriod=period,
        Granularity="MONTHLY",
        Metrics=["UnblendedCost"],
        Filter={"Dimensions": {"Key": "LINKED_ACCOUNT", "Values": [account]}},
    )
    entry, _ = _read_page(response, period)
    _amount(entry["Total"], "UnblendedCost")


def compare_costs(
    client, *, account, billing_view, metric, periods, month_to_date=False
):
    if not re.fullmatch(r"\d{12}", account) or metric not in METRICS:
        raise CostError("cost-invalid-scope")
    params = {
        "Filter": {"Dimensions": {"Key": "LINKED_ACCOUNT", "Values": [account]}},
        "Granularity": "MONTHLY",
        "Metrics": [metric],
        **({"BillingViewArn": billing_view} if billing_view else {}),
    }
    try:
        with localcontext() as context:
            context.prec = 64
            baseline, currency, before, first = _period(
                client, {**params, "TimePeriod": periods[0]}, metric
            )
            comparison, unit, after, second = _period(
                client, {**params, "TimePeriod": periods[1]}, metric
            )
            if currency != unit:
                raise CostError("cost-mixed-units")
            rows = [
                (
                    name,
                    baseline.get(name, ZERO),
                    comparison.get(name, ZERO),
                    comparison.get(name, ZERO) - baseline.get(name, ZERO),
                )
                for name in baseline.keys() | comparison.keys()
            ]
            rows.sort(key=lambda row: (-abs(row[3]), row[0]))
            services = [
                {
                    "service": name or None,
                    "baseline": format(old, "f"),
                    "comparison": format(new, "f"),
                    "delta": format(delta, "f"),
                }
                for name, old, new, delta in rows
            ]
            delta = format(after - before, "f")
            extra = {}
            ids = []
            if month_to_date:
                records, units, estimated, ids = _grouped(
                    client,
                    {**params, "TimePeriod": periods[1]},
                    metric,
                    dimension="RECORD_TYPE",
                )
                if units - {currency}:
                    raise CostError("cost-mixed-units")
                if sum(records.values(), ZERO) != after:
                    raise CostError("cost-unreconciled")
                credits = records.get("Credit", ZERO)
                second["estimated"] = second["estimated"] or estimated
                extra = {
                    "period": "month_to_date",
                    "charges": {
                        "before_credits": format(after - credits, "f"),
                        "credits": format(credits, "f"),
                        "request_ids": ids,
                    },
                }
    except (KeyError, TypeError, IndexError, AttributeError):
        raise CostError("cost-invalid-source") from None
    return {
        "schema": 1,
        "source": "AWS Cost Explorer GetCostAndUsage",
        "scope": {
            "level": "account",
            "account": account,
            "resource_allocation": "unavailable",
        },
        "metric": metric,
        "currency": currency,
        "periods": [first, second],
        "delta": delta,
        "services": services,
        **extra,
        "query_count": len(ids)
        + sum(len(row["grouped_request_ids"]) + 1 for row in (first, second)),
    }
