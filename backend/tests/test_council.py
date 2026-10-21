"""Double-check (AI Council) tests. The model is replaced by scripted answers; SymPy runs for real when installed."""
from __future__ import annotations

import threading
import unittest
from unittest import mock

from study_backend import council

try:
    import sympy  # noqa: F401
    HAVE_SYMPY = True
except ImportError:
    HAVE_SYMPY = False


class FinalAnswerTests(unittest.TestCase):
    def test_final_answer_matches_the_sidebar_rule(self):
        self.assertEqual(council.final_answer("1. step\n\n**Answer:** $x = 6$"), "$x = 6$")
        self.assertEqual(council.final_answer("Final answer: C"), "C")
        self.assertIsNone(council.final_answer("no conclusion"))

    def test_choice_letters(self):
        for text, letter in [("C) 80 km/h", "C"), ("choice **B**", "B"), ("(D)", "D"), ("80 km/h", None)]:
            self.assertEqual(council.choice_letter(text), letter, text)


class ToMathTests(unittest.TestCase):
    def test_latex_is_reduced_to_plain_math(self):
        cases = {
            r"$x = 6$": "6",
            r"$\frac{1}{6}$": "((1)/(6))",
            r"$\sqrt{2}$": "sqrt(2)",
            r"$m\angle ABC = 90^\circ$": "90",
            "80 km/h": "80",
            r"$2 \cdot \pi$": "2 * pi",
        }
        for text, expected in cases.items():
            self.assertEqual(council.to_math(text), expected, text)

    def test_anything_but_plain_math_is_refused(self):
        for text in ['__import__("os").system("x")', "eval(1)", "lambda: 1", "open('f')", "9^9^9^9", "1" * 8,
                     "x" * 200, "the train is faster", "a; b", "a[0]", "C"]:
            self.assertIsNone(council.to_math(text), text)


class CompareTests(unittest.TestCase):
    def fake_sympy(self, a, b):
        return {"status": "equal" if a.replace(" ", "") == b.replace(" ", "") else "different", "detail": f"{a} vs {b}"}

    def test_missing_answer_is_unknown(self):
        self.assertIsNone(council.compare(None, "5")["agree"])

    def test_sympy_decides_when_both_are_math(self):
        r = council.compare("$x = 6$", "6", self.fake_sympy)
        self.assertEqual((r["agree"], r["method"]), (True, "sympy"))
        self.assertFalse(council.compare("5", "7", self.fake_sympy)["agree"])

    def test_choices_and_text(self):
        self.assertTrue(council.compare("C) 80 km/h", "choice C", self.fake_sympy)["agree"])
        self.assertFalse(council.compare("Choice B", "C)", self.fake_sympy)["agree"])
        self.assertTrue(council.compare("The **mitochondria**.", "the mitochondria", self.fake_sympy)["agree"])
        # Different wording that no tool can compare is unknown, never "agree".
        self.assertIsNone(council.compare("It increases", "It goes up", self.fake_sympy)["agree"])


@unittest.skipUnless(HAVE_SYMPY, "SymPy not installed (use backend/.venv)")
class RealSympyTests(unittest.TestCase):
    def test_equivalent_forms(self):
        self.assertEqual(council.sympy_equal("((1)/(6))", "1/6")["status"], "equal")
        self.assertEqual(council.sympy_equal("x+3", "3+x")["status"], "equal")
        self.assertEqual(council.sympy_equal("sqrt(2)", "2^(1/2)")["status"], "equal")
        self.assertEqual(council.sympy_equal("12", "12.0")["status"], "equal")
        self.assertEqual(council.sympy_equal("5", "7")["status"], "different")

    def test_unparseable_input_is_an_error_not_a_crash(self):
        self.assertEqual(council.sympy_equal("(((", "1")["status"], "error")


class RunTests(unittest.TestCase):
    """The council flow with scripted model answers."""

    def run_council(self, first: str, scripted: list[str], sympy_result=None):
        answers = iter(scripted)
        calls = []

        def fake_solve(client, model, messages, **kw):
            calls.append(messages)
            return {"answer": next(answers), "seconds": 1.0}

        patches = [mock.patch.object(council.solver, "solve", side_effect=fake_solve)]
        if sympy_result is not None:
            patches.append(mock.patch.object(council, "sympy_equal", return_value=sympy_result))
        with patches[0]:
            if len(patches) > 1:
                with patches[1]:
                    r = council.run(None, "m", [{"role": "system", "content": "s"}, {"role": "user", "content": "Q"}], first,
                                    num_ctx=1, think=False, cancel=threading.Event(), emit=lambda *_: None)
            else:
                r = council.run(None, "m", [{"role": "system", "content": "s"}, {"role": "user", "content": "Q"}], first,
                                num_ctx=1, think=False, cancel=threading.Event(), emit=lambda *_: None)
        return r, calls

    def test_agreement_confirmed_by_sympy_skips_the_judge(self):
        r, calls = self.run_council("work\n**Answer:** $x = 6$", ["other work\n**Answer:** 6"], {"status": "equal", "detail": "6 = 6"})
        self.assertEqual(len(calls), 1)  # second solver only
        self.assertTrue(r["agree"])
        self.assertEqual(r["confidence"], "High")
        self.assertEqual([c["status"] for c in r["checks"]], ["ran", "ran", "skipped"])
        self.assertNotIn("Final Judge", [e["role"] for e in r["experts"]])

    def test_disagreement_goes_to_the_judge_and_is_reported(self):
        r, calls = self.run_council("**Answer:** 5", ["**Answer:** 7", "Solution A is wrong in step 2.\n**Answer:** 7"],
                                    {"status": "different", "detail": "5 ≠ 7"})
        self.assertEqual(len(calls), 2)
        judge_prompt = calls[1][-1]["content"]
        self.assertIn("Solution A:", judge_prompt)
        self.assertIn("Solution B:", judge_prompt)
        self.assertIs(r["agree"], False)
        self.assertEqual((r["verdict"], r["confidence"]), ("7", "Low"))
        self.assertEqual(r["experts"][-1]["role"], "Final Judge")

    def test_second_solver_never_sees_the_first_answer(self):
        _, calls = self.run_council("**Answer:** SECRET-FIRST", ["**Answer:** SECRET-FIRST"])
        self.assertNotIn("SECRET-FIRST", str(calls[0]))

    def test_sympy_unavailable_is_reported_not_hidden(self):
        r, _ = self.run_council("**Answer:** It increases", ["**Answer:** It increases", "x"])
        sympy_check = next(c for c in r["checks"] if c["name"] == "SymPy comparison")
        self.assertEqual(sympy_check["status"], "unavailable")
        self.assertEqual(r["confidence"], "Medium")  # same words, nothing machine-checked


if __name__ == "__main__":
    unittest.main()
