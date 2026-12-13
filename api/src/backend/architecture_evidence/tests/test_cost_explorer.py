from datetime import date
from unittest.mock import Mock

import pytest
from architecture_evidence.cost_explorer import (
    CostError,
    compare_costs,
    comparison_months,
)

ACCOUNT = "123456789012"
METRIC = "UnblendedCost"
BASELINE = "2026-10"
COMPARISON = "2026-11"
TODAY = date(2026, 12, 12)


def page(
    start, end, *, total=None, services=(), unit="USD", token=None, estimated=False
):
    def amount(value):
        return {METRIC: {"Amount": value, "Unit": unit}}

    return {
        "ResponseMetadata": {"RequestId": "aws-request-id"},
        "ResultsByTime": [
            {
                "TimePeriod": {"Start": start, "End": end},
                "Estimated": estimated,
                "Total": {} if total is None else amount(total),
                "Groups": [
                    {"Keys": [service], "Metrics": amount(value)}
                    for service, value in services
                ],
            }
        ],
        **({"NextPageToken": token} if token else {}),
    }


def responses():
    return [
        page("2026-10-01", "2026-11-01", services=[("Compute", "1.25")], token="two"),
        page("2026-10-01", "2026-11-01", services=[("", "-0.125")]),
        page("2026-10-01", "2026-11-01", total="1.125"),
        page(
            "2026-11-01",
            "2026-12-01",
            services=[("Compute", "1.5"), ("Storage", "-0.125")],
            estimated=True,
        ),
        page("2026-11-01", "2026-12-01", total="1.375", estimated=True),
    ]


def compare(client):
    return compare_costs(
        client,
        account=ACCOUNT,
        billing_view="approved-view",
        metric=METRIC,
        periods=comparison_months(BASELINE, COMPARISON, today=TODAY),
    )


def test_explicit_account_filter_paginated_reconciliation_and_signed_decimals():
    client = Mock()
    client.get_cost_and_usage.side_effect = responses()
    report = compare(client)

    assert report["delta"] == "0.250"
    assert report["currency"] == "USD"
    assert report["periods"][1]["estimated"] is True
    assert report["periods"][0]["reconciled"] is True
    assert report["periods"][0]["total"] == "1.125"
    assert report["scope"]["level"] == "account"
    assert report["scope"]["resource_allocation"] == "unavailable"
    assert {row["service"]: row["delta"] for row in report["services"]} == {
        "Compute": "0.25",
        "Storage": "-0.125",
        None: "0.125",
    }
    assert report["query_count"] == 5
    calls = [call.kwargs for call in client.get_cost_and_usage.call_args_list]
    assert all(
        args["Filter"] == {"Dimensions": {"Key": "LINKED_ACCOUNT", "Values": [ACCOUNT]}}
        and args["BillingViewArn"] == "approved-view"
        and args["Metrics"] == [METRIC]
        for args in calls
    )
    assert calls[1]["NextPageToken"] == "two"
    assert "GroupBy" not in calls[2]
    assert calls[4]["TimePeriod"]["End"] == "2026-12-01"


@pytest.mark.parametrize(
    ("changed", "reason"),
    [
        (page("2026-10-01", "2026-11-01", total="1.11"), "cost-unreconciled"),
        (
            page("2026-10-01", "2026-11-01", total="1.125", unit="EUR"),
            "cost-mixed-units",
        ),
        (page("2026-10-01", "2026-11-01", total="NaN"), "cost-invalid-source"),
        ({"ResultsByTime": []}, "cost-data-unavailable"),
        (page("2026-09-01", "2026-10-01", total="1.125"), "cost-invalid-source"),
    ],
)
def test_incomplete_or_unreconciled_reports_are_rejected(changed, reason):
    client = Mock()
    result = responses()
    result[2] = changed
    client.get_cost_and_usage.side_effect = result
    with pytest.raises(CostError) as failure:
        compare(client)
    assert failure.value.code == reason


@pytest.mark.parametrize(
    "months",
    [
        ("2026-12", "2027-01"),
        ("2026-11", "2026-10"),
        ("2026-11", "2026-11"),
        ("2026-1", "2026-11"),
        ("2025-11", "2026-10"),
    ],
)
def test_two_distinct_closed_months_within_the_supported_range(months):
    with pytest.raises(CostError):
        comparison_months(*months, today=TODAY)


def test_does_not_follow_a_repeated_page_token():
    client = Mock()
    page_with_token = page("2026-10-01", "2026-11-01", token="again")
    client.get_cost_and_usage.return_value = page_with_token
    with pytest.raises(CostError) as failure:
        compare(client)
    assert failure.value.code == "cost-invalid-source"
    assert client.get_cost_and_usage.call_count == 2


@pytest.mark.parametrize(
    "today,prior_start,prior_end,end",
    [
        (date(2026, 12, 12), "2026-11-01", "2026-11-13", "2026-12-13"),
        (date(2027, 1, 1), "2026-12-01", "2026-12-02", "2027-01-02"),
        (date(2024, 3, 31), "2024-02-01", "2024-03-01", "2024-04-01"),
    ],
)
def test_month_to_date_uses_utc_inclusive_today_and_caps_previous_month(
    today, prior_start, prior_end, end
):
    from architecture_evidence.cost_explorer import month_to_date_periods

    assert month_to_date_periods(today=today) == [
        {"Start": prior_start, "End": prior_end},
        {"Start": today.replace(day=1).isoformat(), "End": end},
    ]


@pytest.mark.parametrize("credit", ["-145.927370002", "-1.00"])
def test_month_to_date_discloses_credits_only_if_reconciled(credit):
    from architecture_evidence.cost_explorer import month_to_date_periods

    periods = month_to_date_periods(today=TODAY)

    def sample(index, **kwargs):
        return page(periods[index]["Start"], periods[index]["End"], **kwargs)

    client = Mock()
    client.get_cost_and_usage.side_effect = [
        sample(0, services=[("Compute", "90")]),
        sample(0, total="90"),
        sample(1, services=[("Compute", "-0.0000016265")]),
        sample(1, total="-0.0000016265", estimated=True),
        sample(
            1, services=[("Usage", "145.9273683755"), ("Credit", credit), ("Tax", "0")]
        ),
    ]

    def run():
        return compare_costs(
            client,
            account=ACCOUNT,
            billing_view=None,
            metric=METRIC,
            periods=periods,
            month_to_date=True,
        )

    if credit == "-1.00":
        with pytest.raises(CostError, match="cost-unreconciled"):
            run()
        return
    report = run()
    assert report["period"] == "month_to_date"
    assert report["charges"]["before_credits"] == "145.9273683755"
    assert report["charges"]["credits"] == credit
    assert report["query_count"] == 5
    assert client.get_cost_and_usage.call_args.kwargs["GroupBy"] == [
        {"Type": "DIMENSION", "Key": "RECORD_TYPE"}
    ]
