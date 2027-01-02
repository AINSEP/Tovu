import json
import importlib.util
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location(
    "code_metrics", Path(__file__).resolve().parents[1] / "code-metrics.py"
)
metrics = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = metrics
spec.loader.exec_module(metrics)

SCRIPTS = Path(__file__).resolve().parents[1]
REPO_ROOT = SCRIPTS.parents[1]
measure = metrics.metric_cognitive_complexity


class CyclomaticComplexityTest(unittest.TestCase):
    def test_parse_failure_prevents_publishing_partial_cyclomatic_totals(self):
        with tempfile.TemporaryDirectory(prefix=".metrics-", dir=SCRIPTS) as directory:
            fixture = Path(directory)
            target = fixture.relative_to(REPO_ROOT).as_posix()
            (fixture / "valid.ts").write_text("export function answer() { return 42; }\n", encoding="utf-8")
            clean = metrics.metric_complexity(target, 3)
            self.assertTrue(clean.available, clean.reason)
            self.assertEqual(clean.summary["functions_analysed"], 1)

            # Keep valid source in the same scan so a partial total would otherwise look usable.
            (fixture / "broken.ts").write_text("export const answer = ;\n", encoding="utf-8")
            incomplete = metrics.metric_complexity(target, 3)
            self.assertFalse(incomplete.available)
            self.assertIn("could not parse", incomplete.reason)


class CognitiveComplexityTest(unittest.TestCase):
    def test_reports_zero_breaches_for_a_clean_eslint_scan(self):
        result_json = '[{"filePath": "src/clean.ts", "messages": []}]'
        with patch.object(metrics, "run", return_value=(0, result_json, "")):
            result = metrics.metric_cognitive_complexity("src", 10)

        self.assertTrue(result.available)
        self.assertEqual(result.summary["functions_breaching_threshold"], 0)
        self.assertEqual(result.summary["files_affected"], 0)

    def test_missing_rule_timings_on_one_source_prevents_partial_totals(self):
        result_json = (
            '[{"filePath":"one.ts","messages":[],"stats":{"times":{"passes":'
            '[{"rules":{"sonarjs/cognitive-complexity":{}}}]}}},'
            '{"filePath":"two.ts","messages":[]}]'
        )
        with patch.object(metrics, "run", return_value=(0, result_json, "")):
            result = measure("src", 10)
        self.assertFalse(result.available)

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

    def measure_fixture(self, source: str, filename: str = "example.ts"):
        with tempfile.TemporaryDirectory(prefix=".metrics-", dir=SCRIPTS) as directory:
            target = Path(directory) / filename
            target.write_text(source, encoding="utf-8")
            return measure(target.relative_to(REPO_ROOT).as_posix(), 3)

    def test_execution_failure_overrides_valid_rule_timings(self):
        output = '[{"filePath":"example.ts","messages":[],"stats":{"times":{"passes":[{"rules":{"sonarjs/cognitive-complexity":{}}}]}}}]'
        with patch.dict(measure.__globals__, {"run": lambda *args, **kwargs: (2, output, "failed")}):
            result = measure("example.ts", 3)
        self.assertFalse(result.available)
        self.assertIn("exit 2", result.reason)

    def test_incomplete_results_do_not_interrupt_the_report(self):
        for output in ('[{}]', '[{"filePath":"example.ts","messages":[],"stats":null}]'):
            with self.subTest(output=output), patch.dict(
                measure.__globals__, {"run": lambda *args, **kwargs: (0, output, "")}
            ):
                result = measure("example.ts", 3)
                self.assertFalse(result.available)
                self.assertIn("Unexpected ESLint result", result.reason)

    def test_clean_source_reports_zero_threshold_breaches(self):
        result = self.measure_fixture("export function answer(): number { return 42; }\n")
        self.assertTrue(result.available, result.reason)
        self.assertEqual(result.summary["functions_breaching_threshold"], 0)
        self.assertIsNone(result.summary["max"])
        self.assertEqual(result.raw["max_cognitive_by_file"], {})

    def test_unmeasured_source_stays_unavailable(self):
        result = self.measure_fixture("export const answer = 42;\n", "example.js")
        self.assertFalse(result.available)
        self.assertIn("did not run", result.reason)

    def test_a_parse_failure_does_not_count_as_a_clean_source(self):
        result = self.measure_fixture("export const answer = ;\n")
        self.assertFalse(result.available)
        self.assertIn("could not parse", result.reason)

    def test_breaching_score_still_comes_from_sonarjs(self):
        result = self.measure_fixture("""
export function nested(flags: boolean[]): number {
  if (flags[0]) {
    if (flags[1]) {
      if (flags[2]) {
        if (flags[3]) {
          if (flags[4]) {
            if (flags[5]) return 1;
          }
        }
      }
    }
  }
  return 0;
}
""")
        self.assertTrue(result.available, result.reason)
        self.assertEqual(result.summary["functions_breaching_threshold"], 1)
        self.assertEqual(result.summary["max"], 21)


metric_dead_code = metrics.metric_dead_code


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
            self.assertEqual(cwd, metrics.REPO_ROOT)
            return 0, json.dumps(data), ""
        return run
