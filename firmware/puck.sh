#!/bin/sh
# Runs a command that uses the puck's serial port, one at a time across every shell and agent
# on this computer. Two at once corrupt a flash: opening the port resets the chip mid-write.
#
#   ./puck.sh idf.py flash        any command, run while holding the puck
#   ./puck.sh log [seconds]       print the puck's serial log for a while (default 15 s)
#
# Others wait their turn. PUCK_PORT picks the port; otherwise the first /dev/cu.usbmodem*.
set -e
cd "$(dirname "$0")"
LOCK=/tmp/popsradio-puck.lock

command -v idf.py >/dev/null || . "${IDF_PATH:-$HOME/esp/esp-idf}/export.sh" >/dev/null 2>&1
PUCK_PORT=${PUCK_PORT:-$(ls /dev/cu.usbmodem* /dev/ttyACM* 2>/dev/null | head -1)}
[ -n "$PUCK_PORT" ] || { echo "no puck found on USB" >&2; exit 1; }
export PUCK_PORT ESPPORT="$PUCK_PORT"

if [ "$1" = log ]; then
    set -- python3 -c '
import os, sys, time, serial
end = time.time() + float(sys.argv[1])
s = None
while time.time() < end:
    try:
        # A reset or a pulled cable takes the port away, and the old handle never reads again:
        # open it afresh once it is back.
        s = s or serial.Serial(os.environ["PUCK_PORT"], 115200, timeout=0.5)
        sys.stdout.write(s.read(4096).decode("utf-8", "replace")); sys.stdout.flush()
    except (serial.SerialException, OSError):
        if s: s.close()
        s = None
        time.sleep(0.5)
' "${2:-15}"
fi

# macOS has lockf, Linux has flock. Both wait for the lock, then run the command.
if command -v flock >/dev/null; then lock="flock $LOCK" try="flock -n $LOCK"
else lock="lockf -k $LOCK" try="lockf -k -t 0 $LOCK"; fi
$try true 2>/dev/null || echo "the puck is busy with another command; waiting" >&2
exec $lock "$@"
