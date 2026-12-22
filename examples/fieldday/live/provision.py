"""Prompt privately for Fieldday passwords, then pipe them to the Rust verifier."""
import argparse
import getpass
import json
import os
from pathlib import Path
import subprocess
import sys
import warnings


def main():
    base = Path(__file__).resolve().parent
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("file", type=Path, help="New verifier file in a private directory")
    parser.add_argument("accounts", nargs="+", choices=["desk", "studio", "rowan", "mira"])
    args = parser.parse_args()
    if not sys.stdin.isatty() or not sys.stderr.isatty():
        parser.error("Use an interactive terminal or pipe JSON directly to fieldday-server provision.")
    if len(set(args.accounts)) != len(args.accounts):
        parser.error("Enter each account once.")
    path = args.file.expanduser().absolute()
    if path.exists() or path.is_symlink():
        parser.error("Choose a new verifier file. Existing files are never overwritten.")
    if not path.parent.is_dir() or path.parent.stat().st_mode & 0o077:
        parser.error("Choose a private directory with permissions 700.")
    site = (base / "build/public").resolve()
    if site == path.parent.resolve() or site in path.resolve().parents:
        parser.error("Keep verifier files outside the web directory.")
    warnings.simplefilter("error", getpass.GetPassWarning)
    passwords = {}
    for user in args.accounts:
        password = getpass.getpass(f"Password for {user} (15–128 characters) ")
        if not 15 <= len(password) <= 128 or not password.strip():
            parser.error("Use 15–128 characters including at least one non-space character.")
        if getpass.getpass("Confirm password ") != password:
            parser.error("The passwords did not match.")
        passwords[user] = password
    os.umask(0o077)
    result = subprocess.run([base / "build/fieldday-server", "provision", "--auth-file", path],
                            input=json.dumps(passwords).encode())
    if result.returncode:
        sys.exit(result.returncode)
    print("Provisioned " + ", ".join(args.accounts))


if __name__ == "__main__":
    main()
