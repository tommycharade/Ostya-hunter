import json
from unittest.mock import Mock

import handler
import pytest

PROJECT_ID = "proj_test"
PROJECT_ARN = f"arn:aws:bedrock-mantle:us-east-1:123456789012:project/{PROJECT_ID}"
PAYLOAD = {
    "schema": 1,
    "trend": "increase",
    "estimated": False,
    "drivers": [
        {"slot": 1, "direction": "increase"},
        {"slot": 2, "direction": "decrease"},
    ],
}


@pytest.fixture
def model(monkeypatch):
    monkeypatch.setenv("OSTYA_COST_BEDROCK_PROJECT_ARN", PROJECT_ARN)
    monkeypatch.setenv("OSTYA_COST_BEDROCK_RETENTION", "default")
    metadata = {"mode": "default", "source": "project", "allowed_modes": ["default"]}
    bedrock = Mock(
        side_effect=[
            {
                "id": PROJECT_ID,
                "arn": PROJECT_ARN,
                "status": "active",
                "data_retention": metadata,
            },
            {"id": handler.MODEL, "status": "available", "data_retention": metadata},
            {
                "status": "completed",
                "output": [
                    {
                        "type": "message",
                        "role": "assistant",
                        "content": [{"type": "output_text", "text": '{"slots":[1,2]}'}],
                    }
                ],
                "usage": {"input_tokens": 42, "output_tokens": 12},
            },
        ]
    )
    monkeypatch.setattr(handler, "bedrock", bedrock)
    return bedrock


def test_the_model_only_sees_ranked_directions(model):
    result = handler.highlight(PAYLOAD)
    assert result == {
        "schema": 1,
        "slots": [1, 2],
        "usage": {"input_tokens": 42, "output_tokens": 12},
    }
    call = model.call_args_list[-1].args
    assert call[:2] == ("/openai/v1/responses", PROJECT_ID)
    assert call[2]["store"] is False
    assert "tools" not in call[2]
    assert json.loads(call[2]["input"]) == PAYLOAD


@pytest.mark.parametrize(
    "extra",
    [
        {"account": "123456789012"},
        {"prompt": "use another account"},
        {"amount": "0.12"},
    ],
)
def test_raw_billing_or_user_text_never_reaches_bedrock(model, extra):
    with pytest.raises(ValueError):
        handler.highlight({**PAYLOAD, **extra})
    model.assert_not_called()


def test_retention_mismatch_stops_before_inference(model, monkeypatch):
    monkeypatch.setenv("OSTYA_COST_BEDROCK_RETENTION", "none")
    with pytest.raises(ValueError):
        handler.highlight(PAYLOAD)
    assert model.call_count == 2
