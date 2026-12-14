import ast
import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from guidelines_engine import ClinicalGuidelinesEngine
from rag_query import rag_query_handler


SYNTHETIC_CORPUS = [
    {
        "document_id": "SHARED-001",
        "title": "Shared Transfusion Reference Standard",
        "issuing_organization": "National Standard Body",
        "version": "1.0",
        "publication_date": "2024-01-01",
        "effective_date": "2024-01-01",
        "category": "Shared Reference",
        "visibility": "shared_guideline",
        "status": "active",
        "is_demo": False,
        "sections": [
            {
                "section_id": "S1",
                "section_title": "Shared Hemoglobin Target",
                "page": 1,
                "content": "Pre-transfusion hemoglobin target for thalassemia major is 9.5 to 10.5 g/dL.",
                "keywords": ["hemoglobin", "thalassemia", "target"],
            }
        ],
    },
    {
        "document_id": "ORG-A-ALL",
        "title": "Org A Escalation Policy",
        "issuing_organization": "Org A",
        "version": "2.0",
        "publication_date": "2025-01-01",
        "effective_date": "2025-01-01",
        "category": "Org Policy",
        "visibility": "org_policy",
        "organization_id": "ORG-A",
        "site_id": None,
        "status": "active",
        "is_demo": False,
        "sections": [
            {
                "section_id": "ESC-1",
                "section_title": "Alpha Escalation SLA",
                "page": 2,
                "content": "OrgA escalation token alphaescalate requires notifying the medical officer within 20 minutes.",
                "keywords": ["alphaescalate", "escalation", "sla"],
            }
        ],
    },
    {
        "document_id": "ORG-A-SITE-1",
        "title": "Org A Site 1 Night Desk SOP",
        "issuing_organization": "Org A Site 1",
        "version": "1.0",
        "publication_date": "2025-02-01",
        "effective_date": "2025-02-01",
        "category": "Site SOP",
        "visibility": "org_policy",
        "organization_id": "ORG-A",
        "site_id": "SITE-1",
        "status": "active",
        "is_demo": False,
        "sections": [
            {
                "section_id": "ND-1",
                "section_title": "Site 1 Night Handover",
                "page": 4,
                "content": "SiteOne nightdesk handover checklist token sitenightalpha must be signed at 2200 hours.",
                "keywords": ["sitenightalpha", "nightdesk", "handover"],
            }
        ],
    },
    {
        "document_id": "ORG-B-ALL",
        "title": "Org B Confidential Policy",
        "issuing_organization": "Org B",
        "version": "1.0",
        "publication_date": "2025-03-01",
        "effective_date": "2025-03-01",
        "category": "Org Policy",
        "visibility": "org_policy",
        "organization_id": "ORG-B",
        "site_id": None,
        "status": "active",
        "is_demo": False,
        "sections": [
            {
                "section_id": "B-1",
                "section_title": "Beta Secret Courier",
                "page": 1,
                "content": "OrgB courier procedure token betacourieronly applies strictly to Organization B.",
                "keywords": ["betacourieronly", "courier"],
            }
        ],
    },
    {
        "document_id": "DEMO-ORG-DOC",
        "title": "Demo Synthetic SOP",
        "issuing_organization": "Demo Academic Org",
        "version": "1.0",
        "publication_date": "2026-01-01",
        "effective_date": "2026-01-01",
        "category": "Demo SOP",
        "visibility": "org_policy",
        "organization_id": "ORG-A",
        "site_id": "SITE-1",
        "status": "active",
        "is_demo": True,
        "sections": [
            {
                "section_id": "D-1",
                "section_title": "Simulated Demo Procedure",
                "page": 1,
                "content": "Synthetic academic workflow token demosyntheticsop is for demo mode only.",
                "keywords": ["demosyntheticsop", "simulated"],
            }
        ],
    },
    {
        "document_id": "ORG-A-SUPERSEDED",
        "title": "Org A Superseded SOP",
        "issuing_organization": "Org A",
        "version": "1.0",
        "publication_date": "2020-01-01",
        "effective_date": "2020-01-01",
        "category": "Org Policy",
        "visibility": "org_policy",
        "organization_id": "ORG-A",
        "status": "superseded",
        "is_demo": False,
        "sections": [
            {
                "section_id": "OLD-1",
                "section_title": "Superseded Policy",
                "page": 1,
                "content": "Superseded obsolete policy token oldsupersededrule must never be retrieved.",
                "keywords": ["oldsupersededrule", "obsolete"],
            }
        ],
    },
    {
        "document_id": "ORG-A-ARCHIVED",
        "title": "Org A Archived SOP",
        "issuing_organization": "Org A",
        "version": "1.0",
        "publication_date": "2019-01-01",
        "effective_date": "2019-01-01",
        "category": "Org Policy",
        "visibility": "org_policy",
        "organization_id": "ORG-A",
        "status": "archived",
        "is_demo": False,
        "sections": [
            {
                "section_id": "ARC-1",
                "section_title": "Archived Policy",
                "page": 1,
                "content": "Archived retired policy token oldarchivedrule must never be retrieved.",
                "keywords": ["oldarchivedrule", "retired"],
            }
        ],
    },
    {
        "document_id": "BAD-MISSING-VIS",
        "title": "Unclassified Document",
        "issuing_organization": "Unknown",
        "version": "1.0",
        "publication_date": "2025-01-01",
        "effective_date": "2025-01-01",
        "category": "Unknown",
        "status": "active",
        "organization_id": "ORG-A",
        "is_demo": False,
        "sections": [
            {
                "section_id": "U-1",
                "section_title": "Missing Visibility",
                "page": 1,
                "content": "Unclassified policy token missingvisdoc must fail closed.",
                "keywords": ["missingvisdoc", "unclassified"],
            }
        ],
    },
]


class TestRagStage1Security(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.NamedTemporaryFile("w", suffix=".json", delete=False, encoding="utf-8")
        json.dump(SYNTHETIC_CORPUS, self.tmp)
        self.tmp.close()
        self.engine = ClinicalGuidelinesEngine(corpus_path=self.tmp.name)

    def tearDown(self):
        os.unlink(self.tmp.name)

    def test_shared_guideline_accessible_across_orgs_and_demo(self):
        real_hits = self.engine.retrieve(
            "pre-transfusion hemoglobin target thalassemia",
            organization_id="ORG-B",
            site_id="SITE-9",
            is_demo=False,
        )
        demo_hits = self.engine.retrieve(
            "pre-transfusion hemoglobin target thalassemia",
            organization_id="ORG-DEMO",
            site_id="SITE-DEMO",
            is_demo=True,
        )
        self.assertEqual([h["document_id"] for h in real_hits], ["SHARED-001"])
        self.assertEqual([h["document_id"] for h in demo_hits], ["SHARED-001"])

    def test_cross_organization_retrieval_denied(self):
        hits = self.engine.retrieve(
            "betacourieronly courier Organization B",
            organization_id="ORG-A",
            site_id="SITE-1",
            is_demo=False,
        )
        self.assertEqual(hits, [])

    def test_cross_site_retrieval_denied_while_org_wide_allowed(self):
        other_site_hits = self.engine.retrieve(
            "sitenightalpha nightdesk handover",
            organization_id="ORG-A",
            site_id="SITE-2",
            is_demo=False,
        )
        same_site_hits = self.engine.retrieve(
            "sitenightalpha nightdesk handover",
            organization_id="ORG-A",
            site_id="SITE-1",
            is_demo=False,
        )
        org_wide_hits = self.engine.retrieve(
            "alphaescalate escalation sla",
            organization_id="ORG-A",
            site_id="SITE-2",
            is_demo=False,
        )
        self.assertEqual(other_site_hits, [])
        self.assertEqual([h["document_id"] for h in same_site_hits], ["ORG-A-SITE-1"])
        self.assertEqual([h["document_id"] for h in org_wide_hits], ["ORG-A-ALL"])

    def test_two_way_demo_real_isolation(self):
        real_asking_demo = self.engine.retrieve(
            "demosyntheticsop simulated demo",
            organization_id="ORG-A",
            site_id="SITE-1",
            is_demo=False,
        )
        demo_asking_real = self.engine.retrieve(
            "alphaescalate escalation sla",
            organization_id="ORG-A",
            site_id="SITE-1",
            is_demo=True,
        )
        demo_asking_demo = self.engine.retrieve(
            "demosyntheticsop simulated demo",
            organization_id="ORG-A",
            site_id="SITE-1",
            is_demo=True,
        )
        self.assertEqual(real_asking_demo, [])
        self.assertEqual(demo_asking_real, [])
        self.assertEqual([h["document_id"] for h in demo_asking_demo], ["DEMO-ORG-DOC"])

    def test_superseded_archived_and_missing_visibility_excluded(self):
        for q in [
            "oldsupersededrule obsolete policy",
            "oldarchivedrule retired policy",
            "missingvisdoc unclassified policy",
        ]:
            hits = self.engine.retrieve(q, organization_id="ORG-A", site_id="SITE-1", is_demo=False)
            self.assertEqual(hits, [], f"Expected fail-closed exclusion for query: {q}")

    def test_abstention_and_citations_preserved(self):
        abstained = self.engine.query(
            "pediatric appendicitis surgery antibiotic",
            organization_id="ORG-A",
            site_id="SITE-1",
            is_demo=False,
        )
        self.assertEqual(abstained["status"], "ABSTAINED_NO_CONTEXT")
        self.assertEqual(abstained["citations"], [])
        self.assertIn("DISCLAIMER", abstained["disclaimer"])

        answered = self.engine.query(
            "alphaescalate escalation sla",
            organization_id="ORG-A",
            site_id="SITE-1",
            is_demo=False,
        )
        self.assertEqual(answered["status"], "ANSWERED_GROUNDED")
        self.assertEqual(len(answered["citations"]), 1)
        self.assertEqual(answered["citations"][0]["document_title"], "Org A Escalation Policy")
        self.assertIn("DISCLAIMER", answered["disclaimer"])

    def test_lambda_handler_fails_closed_without_api_key(self):
        prev = os.environ.pop("RAKSHAI_ML_API_KEY", None)
        try:
            res = rag_query_handler({"body": json.dumps({"query": "test"}), "headers": {}}, None)
            self.assertEqual(res["statusCode"], 503)
            os.environ["RAKSHAI_ML_API_KEY"] = "secret-test-key"
            res_bad = rag_query_handler(
                {"body": json.dumps({"query": "test"}), "headers": {"X-API-Key": "wrong"}},
                None,
            )
            self.assertEqual(res_bad["statusCode"], 401)
        finally:
            if prev is None:
                os.environ.pop("RAKSHAI_ML_API_KEY", None)
            else:
                os.environ["RAKSHAI_ML_API_KEY"] = prev

    def test_ml_api_mounts_rag_query_route(self):
        ml_api_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "ml_api.py")
        with open(ml_api_path, "r", encoding="utf-8") as f:
            source = f.read()
        tree = ast.parse(source)
        self.assertIn('"/rag/query"', source)
        self.assertIn('"/health"', source)
        self.assertIn('"/model/info"', source)
        self.assertIn('"/predict/donor-status"', source)
        self.assertIsNotNone(tree)

    def test_chunks_override_preserves_pre_bm25_authorization_and_citations(self):
        override_chunks = [
            {
                "chunk_id": "DEMO-1",
                "document_id": "DEMO-DOC",
                "document_title": "Demo SOP",
                "issuing_organization": "ORG-DEMO-LOCAL",
                "version": "1.0",
                "publication_date": "2026-12-13",
                "visibility": "org_policy",
                "status": "active",
                "organization_id": "ORG-DEMO-LOCAL",
                "site_id": "SITE-DEMO-01",
                "is_demo": True,
                "section_id": "S1",
                "section_title": "Demo Escalation",
                "page": 1,
                "content": "Synthetic demo escalation token demokboverride triggers backup promotion.",
                "keywords": ["demokboverride", "escalation"],
            },
            {
                "chunk_id": "OTHER-ORG-1",
                "document_id": "OTHER-ORG",
                "document_title": "Other Org",
                "issuing_organization": "ORG-OTHER",
                "version": "1.0",
                "publication_date": "2026-12-13",
                "visibility": "org_policy",
                "status": "active",
                "organization_id": "ORG-OTHER",
                "site_id": "SITE-1",
                "is_demo": False,
                "section_id": "S1",
                "section_title": "Other Org Escalation",
                "page": 1,
                "content": "Other org escalation token demokboverride must be filtered out from demo.",
                "keywords": ["demokboverride", "escalation"],
            },
        ]
        demo_res = self.engine.query(
            "demokboverride escalation",
            organization_id="ORG-DEMO-LOCAL",
            site_id="SITE-DEMO-01",
            is_demo=True,
            chunks_override=override_chunks,
        )
        self.assertEqual(demo_res["status"], "ANSWERED_GROUNDED")
        self.assertEqual(len(demo_res["citations"]), 1)
        self.assertEqual(demo_res["citations"][0]["document_title"], "Demo SOP")

        real_res = self.engine.query(
            "demokboverride escalation",
            organization_id="ORG-OTHER",
            site_id="SITE-1",
            is_demo=False,
            chunks_override=override_chunks,
        )
        self.assertEqual(real_res["status"], "ANSWERED_GROUNDED")
        self.assertEqual(real_res["citations"][0]["document_title"], "Other Org")

    def test_out_of_scope_generic_vocabulary_overlap_abstains(self):
        out_of_scope_queries = [
            "What is the exact hospital parking validation policy for blood donors in Bangalore?",
            "How many days of paid leave do phlebotomy nurses receive per year?",
            "What is the Wi-Fi WPA3 password for the blood bank laboratory intranet?",
            "Which accounting software exports quarterly GST tax invoices for blood units?",
        ]
        for query in out_of_scope_queries:
            res = self.engine.query(
                query,
                organization_id="ORG-DEMO-LOCAL",
                site_id="SITE-DEMO-01",
                is_demo=True,
            )
            self.assertEqual(res["status"], "ABSTAINED_NO_CONTEXT", f"Should abstain for: {query}")
            self.assertEqual(res["citations"], [])


if __name__ == "__main__":
    unittest.main()
