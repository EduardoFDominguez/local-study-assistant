# Benchmark Results: Local Study Assistant

Timings and evaluation results measured on real hardware. Each run states the machine, model and settings. A computer with no results here has not been measured.

## How Results Are Produced

`python bench.py` (run from `backend/`) sends each question in [evals/questions.json](../evals/questions.json) to the model through the same solver code the app uses, one at a time. A question passes when a regular expression for the expected result matches the final `Answer:` line, or the whole answer for questions about missing information. A pass shows that the expected result appears; it does not check the explanation. The expressions were checked against one correct and one wrong sample answer each before the run.

- **Seconds:** from sending the request to the last token.
- **First Token:** seconds until the first answer text arrives.
- **Tokens/s:** generation speed reported by Ollama.
- **GPU Share:** part of the loaded model held in GPU memory, from Ollama's `/api/ps`. 0.0 means the model ran on the CPU only.

## Laptop, 2026-10-20

| Field | Detail |
| :---- | :---- |
| Machine | Intel Core i7-10510U, 15.8 GB RAM, Intel UHD Graphics |
| Model | `qwen3.5:4b-q4_K_M`, `think` off, `num_ctx` 8192 |
| Model memory | 3.14 GB, all in system RAM (Ollama `/api/ps`) |
| Free RAM at start | 1.3 GB (with the sidebar, a browser and other apps open) |
| Result | Passed 7 of 7 |

| Question | Pass | Seconds | First Token (s) | Tokens/s | GPU Share |
| :---- | :---- | :---- | :---- | :---- | :---- |
| algebra-linear | Yes | 86.8 | 12.0 | 4.1 | 0.0 |
| calc-product-rule | Yes | 137.4 | 10.4 | 2.8 | 0.0 |
| prob-two-dice | Yes | 165.5 | 12.2 | 4.4 | 0.0 |
| discrete-subsets | Yes | 74.8 | 12.2 | 4.8 | 0.0 |
| mc-prime | Yes | 105.7 | 10.8 | 4.6 | 0.0 |
| physics-kinematics | Yes | 91.4 | 11.6 | 4.3 | 0.0 |
| missing-info | Yes | 105.7 | 14.4 | 4.4 | 0.0 |

The model was already loaded for this run. In the app, the first question after the model had unloaded took 90 seconds for a 262-token answer.

Not measured yet: `think` on, the 9B model, and answer quality beyond the pass check.

## Desktop

Not measured. The desktop has not been available to this project yet.

## Screen Reading, Laptop, 2026-10-20

Same laptop and model as above, `think` off. The test pages are [question.html](../tests/fixtures/question.html) and [equation.html](../tests/fixtures/equation.html), shown in a Microsoft Edge app window at 125% scaling. Each was captured with the app and solved once, so the timings are single runs.

| Test | OCR Result | Answer | Seconds | Tokens |
| :---- | :---- | :---- | :---- | :---- |
| Word problem with choices, whole window, screenshot sent | All question text and choices read exactly, plus the window title and one stray character | Steps seen were correct (400 km in 5 hours); the final answer line was not checked | 147.3 | 291 |
| Same page, dragged region | The three lines inside the box read exactly; a final period outside the box was missing and the cut-off warning appeared | Not solved | n/a | n/a |
| Integral and fraction, whole window, screenshot sent | Integral sign, limits, fraction bar and "≠" lost ("x2 + 1) dx", "for x 3.") | Both correct (12 and x + 3), read from the screenshot | 269.3 | 967 |

Capture times, measured by hand: the window capture and OCR finished within the 4 seconds before the next screenshot; the frozen image under the region selector appeared 0.7 seconds after the button press.

Not measured yet: screenshots of PDFs and slides, small text, multiple monitors, and a text-only run of the same captures for comparison.

## Double-Check, Laptop, 2026-10-21

One real run through the backend handlers (`solve`, then `council`), with `qwen3.5:4b-q4_K_M` on the CPU, `think` off. Question: "A fair die is rolled twice. What is the probability that the sum is 7?"

| Step | Result | Seconds |
| :---- | :---- | :---- |
| First answer | Final line `$$ \frac{1}{6} $$` | 182.4 |
| Independent Solver | Final line `$\frac{1}{6}$` | 102.2 |
| SymPy comparison | Ran: `1/6 = 1/6` | under 5 |
| Final Judge | Skipped: the solutions agree | 0 |
| Outcome | Agree, confidence High | 287.0 total |

This laptop is not the target computer; it shows that the flow works, not how fast it is on the desktop.
