"""Native messaging host for the tests: passes messages between the browser and the test's own Badami."""

import os
import socket
import struct
import sys
import threading

line = socket.socket(socket.AF_UNIX)
try:
    line.connect(os.environ.get("BADAMI_TEST_SOCKET") or sys.argv[0] + ".sock")
except OSError:
    sys.exit(1)


def from_app():
    for message in line.makefile("rb"):
        body = message.rstrip(b"\n")
        sys.stdout.buffer.write(struct.pack("=I", len(body)) + body)
        sys.stdout.buffer.flush()
    os._exit(0)


threading.Thread(target=from_app, daemon=True).start()
while head := sys.stdin.buffer.read(4):
    line.sendall(sys.stdin.buffer.read(struct.unpack("=I", head)[0]) + b"\n")
