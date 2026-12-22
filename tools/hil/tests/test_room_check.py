"""The room check counts the probe's ladder, not whatever the burst detector finds in a quiet room.

Preflight failed on "4 of the probe's tones" and "6 of the probe's tones" with nothing playing. The
detector compares the ladder's bands with each other and has no absolute level, so the microphone's own
hum near 870 Hz, at -70 dBFS, reads as a run of 870 Hz notes.
"""

import re
import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from audio_e2e_probe import detect_bursts, grade_room, read_graded_wav  # noqa: E402
from test_clarity_harmonics import RATE, cycle, phone_ladder, write  # noqa: E402

ROOM_MAX_BURSTS = 3  # merge_gate.mjs
# Seconds at which a sound starts, with no 1.9 s cycle in common.
OFF_LADDER = (0.4, 0.95, 1.7, 2.33, 3.1, 4.2, 5.45, 6.6)


def heard(path: Path, capsys) -> int:
    assert grade_room(str(path)) == 0
    return int(re.search(r"^ROOM\s+(\d+) ladder tones", capsys.readouterr().out, re.M).group(1))


def at_dbfs(samples: np.ndarray, dbfs: float) -> np.ndarray:
    """The ladder scaled so that its strongest partial (0.4 in `phone_ladder`) sits at `dbfs`."""
    return samples * (10 ** (dbfs / 20) / 0.4)


def beeps(level: float, noise: float, starts: tuple[float, ...]) -> np.ndarray:
    """8 s of room noise with 160 ms of 870 Hz at each of `starts`."""
    samples = np.random.default_rng(5).normal(0, noise, RATE * 8)
    t = np.arange(int(RATE * 0.16)) / RATE
    for start in starts:
        at = int(start * RATE)
        samples[at : at + len(t)] += level * np.sin(2 * np.pi * 870 * t)
    return samples


def test_the_hum_of_a_silent_room_is_not_the_ladder(tmp_path, capsys):
    """Built to the measurement: 870 Hz at -70 dBFS, coming and going."""
    hum = beeps(10 ** (-70 / 20), 0.00005, OFF_LADDER)
    path = write(tmp_path / "hum.wav", hum)
    assert len(detect_bursts(*read_graded_wav(str(path)))) > ROOM_MAX_BURSTS
    assert heard(path, capsys) == 0


@pytest.mark.parametrize("dbfs", [-30, -50])
def test_a_loudspeaker_playing_the_ladder_is_heard(tmp_path, capsys, dbfs):
    ladder = phone_ladder(cycle(3, 33), rumble=0.0)
    assert heard(write(tmp_path / "ladder.wav", at_dbfs(ladder, dbfs)), capsys) >= 25


def test_a_ladder_too_faint_to_disturb_a_grade_is_not_counted(tmp_path, capsys):
    ladder = phone_ladder(cycle(3, 33), rumble=0.0)
    assert heard(write(tmp_path / "faint.wav", at_dbfs(ladder, -72)), capsys) == 0


def test_loud_sounds_that_do_not_follow_the_ladder_are_not_counted_as_it(tmp_path, capsys):
    path = write(tmp_path / "beeps.wav", beeps(0.05, 0.0005, OFF_LADDER))
    assert len(detect_bursts(*read_graded_wav(str(path)))) > ROOM_MAX_BURSTS
    assert heard(path, capsys) <= ROOM_MAX_BURSTS
