from drf_spectacular.extensions import (
    OpenApiAuthenticationExtension,
    OpenApiSerializerExtension,
)
from drf_spectacular.openapi import AutoSchema


class CombinedJWTOrAPIKeyAuthenticationScheme(OpenApiAuthenticationExtension):
    target_class = "api.authentication.CombinedJWTOrAPIKeyAuthentication"
    name = "JWT or API Key"

    def get_security_definition(self, auto_schema: AutoSchema):  # noqa: F841
        return {
            "type": "http",
            "scheme": "bearer",
            "bearerFormat": "JWT",
            "description": "Supports both JWT Bearer tokens and API Key authentication. "
            "Use `Bearer <token>` for JWT or `Api-Key <key>` for API keys.",
        }


class ActionResourceSchema(OpenApiSerializerExtension):
    """Include server-assigned IDs on JSON:API action responses, including POST."""

    target_class = "api.v1.action_responses.ActionResource"
    match_subclasses = True

    def map_serializer(self, auto_schema, direction):
        schema = auto_schema._map_serializer(
            self.target, direction, bypass_extensions=True
        )
        if direction == "response":
            schema["properties"]["id"] = {"type": "string"}
            if "id" not in schema["required"]:
                schema["required"].append("id")
        return schema
