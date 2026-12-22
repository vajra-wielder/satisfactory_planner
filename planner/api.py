"""The addresses under /api/. Each is answered by a function that stands beside the
work it asks for, in one of these files, and is put in the table here by @answers;
server.py looks it up (find) and sends what it gives back."""
import inspect

ROUTES: dict = {}   # (method, address) → its function; an address ending in / has everything under it


class BadRequest(ValueError):
    """Input the server can't use — answered with 400 and this message."""


class NotFound(LookupError):
    """Nothing there — answered with 404 and this message."""


def answers(method: str, address: str):
    """This function answers method (GET, WRITE: a POST or PUT, DELETE) on the address.
    It takes the request (req: server.Handler) or nothing, and gives back what is sent
    as JSON — None when it has answered itself: a file, or another code."""
    def add(fn):
        takes = list(inspect.signature(fn).parameters)
        if takes not in ([], ["req"]):
            raise TypeError(f"{fn.__name__} answers {address}, so it takes req or nothing")
        ROUTES[method, address] = fn if takes else lambda req: fn()
        return fn
    return add


def find(method: str, path: str):
    """(the function that answers, what follows its address) — None when nothing does."""
    if (method, path) in ROUTES:
        return ROUTES[method, path], ""
    at = path.find("/", len("/api/")) + 1         # /api/scenarios/iron is under /api/scenarios/
    return ROUTES.get((method, path[:at])), path[at:]
