import unittest

from workers.remediation.hosted import validate_grant


_BUCKET = "ostya-synthetic-artifacts"
_REGION = "eu-west-2"
_KEY = "remediation/tenant/job/attempt/source.json"
_URL = (
    f"https://{_BUCKET}.s3.{_REGION}.amazonaws.com/{_KEY}"
    "?versionId=immutable&X-Amz-Signature=synthetic"
)


class HostedGrantTests(unittest.TestCase):
    def test_grant_names_the_exact_versioned_object(self):
        self.assertEqual(validate_grant(_URL, _BUCKET, _REGION, _KEY, read=True), _URL)

    def test_grants_cannot_redirect_access_to_other_objects_or_hosts(self):
        for url in (
            _URL.replace("amazonaws.com", "amazonaws.com.example.invalid"),
            _URL.replace("source.json", "../source.json"),
            _URL.replace("source.json", "scope.json"),
            _URL.replace("versionId=immutable&", ""),
            _URL.replace("https://", "http://"),
            _URL + "#untrusted",
        ):
            with self.subTest(url=url), self.assertRaises(ValueError):
                validate_grant(url, _BUCKET, _REGION, _KEY, read=True)

    def test_write_grants_use_current_attempt_output(self):
        url = _URL.replace("versionId=immutable&", "").replace(
            "source.json", "candidate.json"
        )
        validate_grant(
            url,
            _BUCKET,
            _REGION,
            _KEY.replace("source.json", "candidate.json"),
            read=False,
        )
        with self.assertRaises(ValueError):
            validate_grant(_URL, _BUCKET, _REGION, _KEY, read=False)
