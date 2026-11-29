import json
import os
import unittest

from fastapi.testclient import TestClient

from backend.app.ml_api import app


SYNTHETIC_API_KEY = "synthetic-ml-api-test-key"
SYNTHETIC_PAYLOAD = {
    "cycle_of_donations": 0.0,
    "frequency_in_days": 0.0,
    "registration_days": 720.0,
    "role": "Guest",
    "blood_group": "B Positive",
    "gender": "Female",
    "donor_type": "Other",
    "eligibility_status": "not eligible",
}


class TestMinimalMLApiSurface(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.previous_api_key = os.environ.get("RAKSHAI_ML_API_KEY")
        os.environ["RAKSHAI_ML_API_KEY"] = SYNTHETIC_API_KEY
        cls.client = TestClient(app)

    @classmethod
    def tearDownClass(cls):
        if cls.previous_api_key is None:
            os.environ.pop("RAKSHAI_ML_API_KEY", None)
        else:
            os.environ["RAKSHAI_ML_API_KEY"] = cls.previous_api_key

    def test_only_health_metadata_and_prediction_routes_are_exposed(self):
        paths = {route.path for route in app.routes}
        self.assertTrue({"/health", "/model/info", "/predict/donor-status"}.issubset(paths))
        self.assertEqual(self.client.get("/donors").status_code, 404)

    def test_health_and_metadata_report_loaded_artifact_identity(self):
        health = self.client.get("/health")
        self.assertEqual(health.status_code, 200)
        self.assertTrue(health.json()["model_loaded"])

        info = self.client.get("/model/info")
        self.assertEqual(info.status_code, 200)
        payload = info.json()
        with open(os.path.join(os.path.dirname(__file__), "..", "model_artifacts", "model_metadata.json"), encoding="utf-8") as metadata_file:
            metadata = json.load(metadata_file)
        self.assertEqual(payload["version"], metadata["version"])
        self.assertEqual(len(payload["feature_order"]), metadata["training_dimensions"]["features"])
        self.assertIn("NOT a prospectively validated", payload["limitation_statement"])

    def test_prediction_uses_loaded_model_and_requires_api_key(self):
        unauthorized = self.client.post("/predict/donor-status", json=SYNTHETIC_PAYLOAD)
        self.assertEqual(unauthorized.status_code, 401)

        response = self.client.post(
            "/predict/donor-status",
            json=SYNTHETIC_PAYLOAD,
            headers={"X-API-Key": SYNTHETIC_API_KEY},
        )
        self.assertEqual(response.status_code, 200)
        result = response.json()
        self.assertIn(result["status_label"], {"Active", "Inactive"})
        self.assertIn(result["is_inactive"], {0, 1})
        self.assertEqual(result["model_version"], "1.0.0")
        self.assertAlmostEqual(sum(result["probabilities"].values()), 1.0, places=2)

    def test_invalid_prediction_is_rejected_by_schema_validation(self):
        payload = dict(SYNTHETIC_PAYLOAD)
        payload["cycle_of_donations"] = -1
        response = self.client.post(
            "/predict/donor-status",
            json=payload,
            headers={"X-API-Key": SYNTHETIC_API_KEY},
        )
        self.assertEqual(response.status_code, 422)


if __name__ == "__main__":
    unittest.main()
