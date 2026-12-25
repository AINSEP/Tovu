import importlib.util
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location(
    "code_metrics", Path(__file__).resolve().parents[1] / "code-metrics.py"
)
metrics = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = metrics
spec.loader.exec_module(metrics)


class CognitiveComplexityTest(unittest.TestCase):
    def test_reports_zero_breaches_for_a_clean_eslint_scan(self):
        result_json = '[{"filePath": "src/clean.ts", "messages": []}]'
        with patch.object(metrics, "run", return_value=(0, result_json, "")):
            result = metrics.metric_cognitive_complexity("src", 10)

        self.assertTrue(result.available)
        self.assertEqual(result.summary["functions_breaching_threshold"], 0)
        self.assertEqual(result.summary["files_affected"], 0)

    def test_empty_eslint_scan_is_unavailable(self):
        with patch.object(metrics, "run", return_value=(0, "[]", "")):
            result = metrics.metric_cognitive_complexity("src", 10)

        self.assertFalse(result.available)

    def test_ignored_files_do_not_count_as_a_scan(self):
        result_json = (
            '[{"filePath": "src/ignored.ts", "messages": '
            '[{"severity": 1, "message": "File ignored because no matching configuration was supplied."}]}]'
        )
        with patch.object(metrics, "run", return_value=(0, result_json, "")):
            result = metrics.metric_cognitive_complexity("src", 10)

        self.assertFalse(result.available)

    def test_unrecognized_score_prevents_partial_totals(self):
        result_json = (
            '[{"filePath": "src/mixed.ts", "messages": ['
            '{"ruleId": "sonarjs/cognitive-complexity", "message": "Cognitive Complexity from 18"},'
            '{"ruleId": "sonarjs/cognitive-complexity", "message": "Unexpected score format"}]}]'
        )
        with patch.object(metrics, "run", return_value=(0, result_json, "")):
            result = metrics.metric_cognitive_complexity("src", 10)

        self.assertFalse(result.available)

    def test_clean_file_without_cognitive_rule_is_unavailable(self):
        result_json = (
            '[{"filePath": "config.js", "messages": [], "stats": {"times": '
            '{"passes": [{"rules": {"other": {"total": 1}}}]}}}]'
        )
        with patch.object(metrics, "run", return_value=(0, result_json, "")):
            result = metrics.metric_cognitive_complexity(".", 10)

        self.assertFalse(result.available)

    def test_rule_execution_confirms_clean_javascript_scan(self):
        result_json = (
            '[{"filePath": "src/clean.js", "messages": [], "stats": {"times": '
            '{"passes": [{"rules": {"sonarjs/cognitive-complexity": {"total": 1}}}]}}}]'
        )
        with patch.object(metrics, "run", return_value=(0, result_json, "")) as run:
            result = metrics.metric_cognitive_complexity("src", 10)

        self.assertIn("--stats", run.call_args.args[0])
        self.assertTrue(result.available)
        self.assertEqual(result.summary["functions_breaching_threshold"], 0)

    def test_fatal_error_prevents_partial_totals(self):
        result_json = (
            '[{"filePath": "src/valid.ts", "messages": ['
            '{"ruleId": "sonarjs/cognitive-complexity", "message": "Cognitive Complexity from 18"}]},'
            '{"filePath": "src/broken.ts", "messages": [{"fatal": true, "message": "Parse error"}]}]'
        )
        with patch.object(metrics, "run", return_value=(1, result_json, "")):
            result = metrics.metric_cognitive_complexity("src", 10)

        self.assertFalse(result.available)
