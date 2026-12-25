"""Regression coverage for scoping Knip's root report to a source tree."""

import json
import runpy
import unittest
from pathlib import Path
from unittest.mock import patch


metrics = runpy.run_path(str(Path(__file__).resolve().parents[1] / "code-metrics.py"))
metric_dead_code = metrics["metric_dead_code"]


class DeadCodeTest(unittest.TestCase):
    def test_filters_files_and_exports_from_the_root_report(self):
        data = {
            "files": [
                "apps/website/src/unused.ts",
                "apps/website/src-other/unused.ts",
                "apps/admin/src/unused.ts",
            ],
            "issues": [
                {
                    "file": "apps/website/src/content.ts",
                    "exports": [{"name": "unused", "line": 4}],
                    "duplicates": [[{"name": "aliasA", "line": 7}, {"name": "aliasB", "line": 9}]],
                    "enumMembers": {"Choice": [{"name": "NeverUsed", "line": 12}]},
                },
                {"file": "apps/admin/src/content.ts", "types": [{"name": "Unused", "line": 2}]},
            ],
        }
        with patch.dict(metric_dead_code.__globals__, {"run": self.knip_report(data)}):
            result = metric_dead_code("apps/website/src/", 10)

        self.assertTrue(result.available)
        self.assertEqual(result.summary["unused_file_candidates"], 1)
        self.assertEqual(result.detail[0]["items"], ["apps/website/src/unused.ts"])
        self.assertEqual(result.summary["unused_export_candidates"], 4)
        self.assertEqual(result.detail[1]["items"], [
            {"file": "apps/website/src/content.ts", "symbol": "unused", "line": 4, "kind": "exports"},
            {"file": "apps/website/src/content.ts", "symbol": "aliasA", "line": 7, "kind": "duplicates"},
            {"file": "apps/website/src/content.ts", "symbol": "aliasB", "line": 9, "kind": "duplicates"},
            {"file": "apps/website/src/content.ts", "symbol": "NeverUsed", "line": 12, "kind": "enumMembers"},
        ])

    def test_missing_report_fields_are_unavailable(self):
        with patch.dict(metric_dead_code.__globals__, {"run": self.knip_report({})}):
            result = metric_dead_code("apps/website/src", 10)

        self.assertFalse(result.available)

    def knip_report(self, data):
        def run(command, *, timeout, cwd=None):
            self.assertNotIn("--directory", command)
            self.assertEqual(cwd or metrics["REPO_ROOT"], metrics["REPO_ROOT"])
            return 0, json.dumps(data), ""
        return run
