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
