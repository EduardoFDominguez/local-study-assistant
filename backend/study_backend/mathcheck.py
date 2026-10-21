"""Run as a separate process: compare two plain-math expressions with SymPy.

Reads {"a": "...", "b": "..."} from stdin and prints {"status": "equal" | "different" | "error", "detail": "..."}.
The parent (council.py) only sends strings that passed a strict character and name whitelist, and
kills this process after a few seconds, so SymPy's parser never sees arbitrary model output.
"""
import json
import sys

try:
    from sympy import simplify
    from sympy.parsing.sympy_parser import convert_xor, implicit_multiplication_application, parse_expr, standard_transformations
except ImportError:
    print(json.dumps({"status": "error", "detail": "SymPy is not installed"}))
    sys.exit(0)

T = standard_transformations + (implicit_multiplication_application, convert_xor)

try:
    req = json.loads(sys.stdin.read())
    a = parse_expr(req["a"], transformations=T, evaluate=True)
    b = parse_expr(req["b"], transformations=T, evaluate=True)
    diff = simplify(a - b)
    if diff == 0:
        print(json.dumps({"status": "equal", "detail": f"{a} = {b}"}))
    elif diff.is_number and abs(complex(diff.evalf())) < 1e-9:
        print(json.dumps({"status": "equal", "detail": f"{a} = {b} (numerically)"}))
    else:
        print(json.dumps({"status": "different", "detail": f"{a} ≠ {b}"}))
except Exception as e:  # noqa: BLE001 - any parse/simplify failure means "not checked"
    print(json.dumps({"status": "error", "detail": type(e).__name__}))
