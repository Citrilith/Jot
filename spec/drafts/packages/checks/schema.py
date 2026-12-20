"""Optional structural checks for the package draft with Python and jsonschema 4."""

from copy import deepcopy
import json
from pathlib import Path

from jsonschema import Draft202012Validator


BASE = Path(__file__).resolve().parents[1]
WORKSHOP = BASE / "examples/json/workshop"


def read(file):
    return json.loads(file.read_text(encoding="utf-8"))


def validator(name):
    schema = read(BASE / "schema" / (name + ".schema.json"))
    Draft202012Validator.check_schema(schema)
    return Draft202012Validator(schema)


def check(schema, source, edits):
    schema.validate(source)
    for path, value in edits:
        candidate = deepcopy(source)
        target = candidate
        for part in path[:-1]:
            target = target[part]
        target[path[-1]] = value
        if schema.is_valid(candidate):
            raise AssertionError(f"Unexpectedly allowed {path} = {value!r}")


def main():
    manifest = validator("manifest")
    lock = validator("lock")
    for file in sorted((BASE / "examples").rglob("jotkit.json")):
        manifest.validate(read(file))
    counter = BASE / "examples/counter"
    lock.validate(read(counter / "jot.lock"))
    first_add = read(BASE / "examples/first-add.json")
    if manifest.is_valid(first_add["before"]):
        raise AssertionError("The initial counter is still unmanaged")
    lock.validate(first_add["expected"]["changes"][-1]["value"])
    check(manifest, read(WORKSHOP / "jotkit.json"), [
        (["workspace", "members"], []),
        (["workspace", "members"], ["one", "one"]),
        (["workspace", "members"], ["../other"]),
        (["workspace", "members"], ["**"]),
        (["profile"], "local"),
    ])
    lib = read(WORKSHOP / "packages/controls/jotkit.json")
    check(manifest, lib, [
        (["edition"], "0.5"),
        (["profile"], "template"),
        (["package", "version"], "1"),
        (["package", "version"], "01.0.0"),
        (["package", "version"], "1.0.0-01"),
        (["package", "version"], "1.0.0+host"),
        (["package", "name"], "@team/Bad"),
        (["package", "name"], "a--b"),
        (["package", "name"], "bad\n"),
        (["exports", "move"], "./bad.joss\n"),
        (["package", "postinstall"], "unknown"),
        (["dependencies"], {"app": {"path": "./other"}}),
        (["dependencies", "points"], {}),
        (["dependencies", "points"], {"path": "../other"}),
        (["dependencies", "points"], {"path": "/tmp/other"}),
        (["dependencies", "points"], {"path": "./lib", "workspace": "other"}),
        (["dependencies", "points"], {"registry": "public"}),
        (["exports"], {"*": "./lib.jots"}),
        (["exports", "move"], "./../Move.jot"),
        (["exports", "move"], "./move.js"),
        (["exports", "move"], "./x%2fy.jot"),
    ])
    local = deepcopy(lib)
    local["package"]["version"] = "1.0.0-rc.1"
    local["dependencies"] = {"score": {"path": "./deps/score"}}
    local["exports"]["styles/buttons"] = "./theme/buttons.joss"
    manifest.validate(local)
    check(lock, read(BASE / "examples/workshop/jot.lock"), [
        (["format"], 2),
        (["format"], "1"),
        (["members"], []),
        (["packages", 0, "path"], "/Users/example"),
        (["packages", 0, "integrity"], "local-source-hash"),
        (["packages", 1, "dependencies", "points"], "../outside"),
    ])
    print("Draft schemas, fixtures, path dependency and invalid input checks passed.")


if __name__ == "__main__":
    main()
