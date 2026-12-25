import runpy
import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parents[1]
REPO_ROOT = SCRIPTS.parents[1]
measure = runpy.run_path(str(SCRIPTS / "code-metrics.py"))["metric_cognitive_complexity"]


class CognitiveComplexityTest(unittest.TestCase):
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
