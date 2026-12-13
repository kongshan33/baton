"""Hand-calculated expectations for synthetic_v1. No service, database or user records."""

import unittest

from recalculate import calculate, load_sample


def group(report, version, risk, mode="baton"):
    match, = [r for r in report["groups"] if r["group"]["version_group"] == version
              and r["group"]["risk_start"] == risk and r["group"]["mode"] == mode]
    return match


class SyntheticSample(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.report = calculate(*load_sample())

    def test_all_starts_and_shared_cost(self):
        self.assertTrue(self.report["synthetic"])
        self.assertEqual((self.report["started"], len(self.report["groups"])), (10, 5))
        sample = group(self.report, "v1", "standard")
        self.assertEqual(sample["status"], {"DONE": 2, "FAILED": 1})
        cost = sample["effort"]
        self.assertEqual(cost["total_min"], 4 + 6 + 10)
        self.assertEqual((cost["accepted"], cost["min_per_accepted"]), (2, 10))
        self.assertEqual(cost["quota_wait_min_known"], 40)
        self.assertEqual(cost["known_by_category"]["shared_min"], 2)
        shares = [g["effort"]["known_by_category"]["shared_min"] for g in self.report["groups"]]
        self.assertEqual(sum(shares), 3)
        solo = group(self.report, "v1", "standard", "single_agent")
        self.assertEqual((solo["effort"]["total_min"], solo["effort"]["accepted"]), (8, 1))
        self.assertEqual(solo["decisions"], {"accepted": 1, "no_feedback": 1})
        self.assertEqual(group(self.report, "v2", "high")["effort"]["min_per_accepted"], 6)

    def test_zero_acceptances_and_missing_minutes(self):
        high = group(self.report, "v1", "high")
        self.assertEqual(high["status"], {"CANCELLED": 1, "DONE": 1})
        self.assertEqual(high["decisions"]["rejected"], 1)
        self.assertEqual((high["effort"]["total_min"], high["effort"]["accepted"]), (8, 0))
        self.assertEqual(high["effort"]["min_per_accepted"], "unknown")
        self.assertEqual(high["quality"]["coverage_rate"], "unknown")
        incomplete = group(self.report, "v2", "standard")
        self.assertEqual(incomplete["status"]["WAITING_INPUT"], 1)
        cost = incomplete["effort"]
        self.assertEqual((cost["missing_tasks"], cost["missing_cells"]), (1, 2))
        self.assertEqual((cost["known_min"], cost["accepted"], cost["lower_bound_per_accepted"]), (6, 1, 6))
        self.assertEqual((cost["total_min"], cost["min_per_accepted"]), ("unknown", "unknown"))

    def test_readiness_and_intervention(self):
        core = group(self.report, "v1", "standard")["efficiency"]
        self.assertEqual((core["no_intervention"], core["started"], core["not_reached"]), (1, 3, 1))
        self.assertEqual((core["minutes_sorted"], core["median_min"]), ([10, 30], 20))
        high = group(self.report, "v1", "high")["efficiency"]
        self.assertEqual((high["reached_missing_time"], high["not_reached"]), (1, 1))
        self.assertEqual(high["median_min"], "unknown")
        solo = group(self.report, "v1", "standard", "single_agent")["efficiency"]
        self.assertEqual((solo["intervention_unknown"], solo["ready_unknown"]), (1, 1))
        self.assertEqual(solo["no_intervention_rate"], "unknown")
        self.assertEqual(group(self.report, "v2", "standard")["efficiency"]["pending"], 1)

    def test_different_denominators(self):
        totals = self.report["merged"], self.report["redeliveries"], self.report["outside_window"]
        self.assertEqual(totals, (6, 1, 1))
        sample = group(self.report, "v1", "standard")
        quality, audits = sample["quality"], sample["audits"]
        self.assertEqual((quality["full"], quality["merged"], quality["confirmed_defects"]), (2, 2, 1))
        self.assertEqual(quality["signals_by_kind"], {"ci_failure": 1, "revert": 1})
        for key in ("affected", "reverted", "defective"):
            self.assertEqual((quality[key]["observed_deliveries"], quality[key]["rate"]), (1, 0.5))
        rates = [audits[k]["rate"] for k in ("false_blocks", "waivers", "review_misses")]
        self.assertEqual(rates, [0.25, 0.5, 0.5])
        unknown = group(self.report, "v1", "high")["audits"]
        self.assertEqual(unknown["waivers"]["unknown_done"], 1)
        self.assertEqual(unknown["review_misses"]["unknown_tasks"], 1)
        self.assertEqual(unknown["waivers"]["rate"], "unknown")

    def test_partial_absent_and_open_coverage(self):
        solo = group(self.report, "v1", "standard", "single_agent")["quality"]
        self.assertEqual((solo["merged"], solo["coverage_rate"]), (2, 0.5))
        self.assertEqual(solo["confirmed_defects_known"], 1)
        self.assertEqual(solo["signals_by_kind"], {"hotfix": 1})
        absent = group(self.report, "v2", "standard")["quality"]
        self.assertEqual((absent["coverage"]["none"], absent["coverage_rate"]), (1, 0))
        self.assertEqual(absent["confirmed_defects_known"], "unknown")
        early = group(self.report, "v2", "high")["quality"]
        self.assertEqual((early["windows"]["open"], early["attribution"]["pending"]), (1, 1))
        for quality in (solo, absent, early):
            self.assertEqual(quality["confirmed_defects"], "unknown")
            self.assertEqual(quality["affected"]["rate"], "unknown")
            self.assertEqual(quality["without_full_coverage"], 1)

    def test_same_window_audits(self):
        sample = group(self.report, "v1", "standard")
        self.assertEqual(sample["audits"]["false_blocks"]["assessed"], 4)
        scoped = sample["window_audits"]
        self.assertEqual(scoped["tasks"], 2)
        self.assertEqual((scoped["false_blocks"]["hits"], scoped["false_blocks"]["assessed"]), (1, 3))
        self.assertEqual((scoped["review_misses"]["rate"], scoped["waivers"]["rate"]), (0.5, 0.5))
        self.assertEqual(group(self.report, "v2", "standard")["window_audits"]["tasks"], 0)
        rows, ledger = load_sample()
        del ledger["audit_receipts"]["d1"]
        limited = group(calculate(rows, ledger), "v1", "standard")["window_audits"]
        self.assertEqual(limited["false_blocks"]["unknown_tasks"], 1)

    def test_duplicate_events_and_delivery_columns(self):
        rows, ledger = load_sample()
        ledger["signals"].pop(1)
        ledger["shared_costs"].append(ledger["shared_costs"][0])
        # A repeated delivery slot must not duplicate time, defects or audit counts.
        for col in list(rows[1])[list(rows[1]).index("delivery_ref"):]:
            rows[1][col] += "^" + rows[1][col]
        self.assertEqual(calculate(rows, ledger), {**self.report, "redeliveries": 0})

    def test_reject_conflicting_evidence(self):
        for key, value in (("shared_min", "3"), ("quality_cutoff_at", "2030-01-09T10:00:00Z"),
                           ("decision_ref", "na"), ("task_status", "DRAFT"), ("coverage", "full^full")):
            rows, ledger = load_sample()
            rows[0][key] = value
            with self.subTest(key=key), self.assertRaises(ValueError):
                calculate(rows, ledger)
        rows, ledger = load_sample()
        with self.assertRaisesRegex(ValueError, "duplicate task"):
            calculate(rows + [rows[0]], ledger)


if __name__ == "__main__":
    unittest.main(verbosity=2)
