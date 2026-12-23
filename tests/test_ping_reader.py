import numpy as np
import pytest

from opensonar.singlebeam import PROFILE, PingReader, Profile, encode, encode_profile


def _profile(distance=3.0, n=20, length=2.0, number=7, strength=None):
    s = np.zeros(n, dtype=np.uint8) if strength is None else np.asarray(strength, dtype=np.uint8)
    return Profile(
        s, 0.0, length, gain=3, distance=distance,
        confidence=90, number=number, pulse=1e-4,
    )


def _snapshot(profiles):
    return [
        (p.distance, p.confidence, p.number, p.start, p.length,
         p.gain, p.pulse, np.asarray(p.strength).tobytes())
        for p in profiles
    ]


def _set_wire_size(packet, size):
    data = bytearray(packet)
    data[2:4] = int(size).to_bytes(2, "little")
    return bytes(data)


_STREAM = (
    encode_profile(_profile(distance=1.0, number=1))
    + encode(5, b"abc")
    + encode_profile(_profile(distance=2.0, number=2))
)

_BAD_PACKET = encode_profile(_profile(distance=1.0, number=123))

_TAIL = (
    b"".join(encode_profile(_profile(distance=1.0, number=i)) for i in range(199))
    + encode_profile(_profile(distance=9.0, number=999))
)

_BASE_PAYLOAD = encode_profile(_profile())[8:-2]
_DECLARED_MORE = bytearray(_BASE_PAYLOAD)
_DECLARED_MORE[24:26] = (21).to_bytes(2, "little")

_MALFORMED_PROFILES = [
    pytest.param(encode(PROFILE, b""), id="empty-payload"),
    pytest.param(encode(PROFILE, b"\x00" * 25), id="short-payload"),
    pytest.param(encode(PROFILE, bytes(_DECLARED_MORE)), id="declared-more-than-data"),
    pytest.param(encode(PROFILE, _BASE_PAYLOAD + b"\x00"), id="data-more-than-declared"),
    pytest.param(encode_profile(_profile(n=19)), id="fewer-than-20-points"),
    pytest.param(encode_profile(_profile(length=0.0)), id="zero-profile-length"),
]


@pytest.mark.parametrize("cut", range(len(_STREAM) + 1))
def test_every_split_point_matches_whole_feed(cut):
    """Splitting the byte stream at any position gives the same profiles with no errors."""
    whole_reader = PingReader()
    whole = whole_reader.feed(_STREAM)

    reader = PingReader()
    got = reader.feed(_STREAM[:cut]) + reader.feed(_STREAM[cut:])

    assert len(got) == 2
    assert _snapshot(got) == _snapshot(whole)
    assert reader.bad == 0 and whole_reader.bad == 0


def test_byte_by_byte_feed_matches_whole_feed():
    """Feeding the stream one byte at a time yields the same profiles with no errors."""
    whole_reader = PingReader()
    whole = whole_reader.feed(_STREAM)

    reader, got = PingReader(), []
    for byte in _STREAM:
        got += reader.feed(bytes((byte,)))

    assert len(got) == 2
    assert _snapshot(got) == _snapshot(whole)
    assert reader.bad == 0 and whole_reader.bad == 0


def test_random_garbage_without_BR_does_not_hide_good_packets():
    """Fixed-seed garbage that contains no 'BR' before, between, and after good packets leaves them readable."""
    rng = np.random.default_rng(20240517)

    def junk(n):
        values = rng.integers(0, 256, size=n)
        return bytes(0x41 if int(x) == 0x42 else int(x) for x in values)

    first = encode_profile(_profile(distance=1.0, number=1))
    second = encode_profile(_profile(distance=2.0, number=2))
    wire = junk(1000) + first + junk(500) + second + junk(1200)

    reader = PingReader()
    got = reader.feed(wire)

    clean_reader = PingReader()
    expected = clean_reader.feed(first + second)

    assert len(got) == 2
    assert _snapshot(got) == _snapshot(expected)
    assert reader.bad == 0 and clean_reader.bad == 0


@pytest.mark.parametrize("pos", range(len(_BAD_PACKET)))
def test_single_byte_corruption_recovers_among_many_good_packets(pos):
    """Flipping any one byte of a leading packet never raises and still yields at least 190 of 200 following good profiles including the last."""
    corrupted = bytearray(_BAD_PACKET)
    corrupted[pos] ^= 0xFF

    reader = PingReader()
    got = reader.feed(bytes(corrupted) + _TAIL)

    assert len(got) >= 190
    assert got[-1].distance == 9.0


@pytest.mark.parametrize("size", [0, 30, 60, 4096])
def test_corrupted_wire_length_eventually_resynchronises(size):
    """A zero, too-small, too-large, or 4096 wire length recovers after enough following good packets."""
    corrupted = _set_wire_size(encode_profile(_profile(number=1)), size)
    tail = (
        b"".join(
            encode_profile(_profile(distance=1.0, number=i + 2))
            for i in range(119)
        )
        + encode_profile(_profile(distance=9.0, number=999))
    )

    reader = PingReader()
    assert reader.feed(corrupted) == []

    got = reader.feed(tail)
    assert reader.bad >= 1
    assert got[-1].distance == 9.0


@pytest.mark.parametrize("size", [4097, 65535])
def test_wire_length_above_4096_skipped_immediately(size):
    """A wire length above 4096 is discarded and counted bad immediately, after which a good packet is read."""
    corrupted = _set_wire_size(encode_profile(_profile(number=1)), size)

    reader = PingReader()
    assert reader.feed(corrupted) == []
    assert reader.bad == 1

    got = reader.feed(encode_profile(_profile(distance=5.0, number=2)))
    assert reader.bad == 1
    assert [p.distance for p in got] == [5.0]


def test_checksum_error_with_correct_length_is_skipped_once():
    """A correct-length packet whose checksum alone is wrong adds one to bad and lets the next good packet through immediately."""
    corrupted = bytearray(encode_profile(_profile(number=1)))
    assert int.from_bytes(corrupted[2:4], "little") == len(corrupted) - 10
    corrupted[-1] ^= 1

    reader = PingReader()
    got = reader.feed(
        bytes(corrupted) + encode_profile(_profile(distance=2.0, number=2))
    )

    assert reader.bad == 1
    assert [p.distance for p in got] == [2.0]


def test_good_profile_payload_containing_BR_is_fully_decoded():
    """A valid profile whose payload itself contains 'BR' is decoded without truncation."""
    strength = np.zeros(20, dtype=np.uint8)
    strength[4] = 0x42
    strength[5] = 0x52
    profile = _profile(distance=4.0, number=11, strength=strength)
    wire = encode_profile(profile)

    assert b"BR" in wire[8:-2]

    reader = PingReader()
    got = reader.feed(wire)

    assert len(got) == 1
    assert got[0].distance == 4.0
    assert np.array_equal(got[0].strength, strength.astype(float))
    assert reader.bad == 0


def test_good_packet_inside_bad_packet_payload_is_recovered():
    """A complete valid packet embedded in the payload of a checksum-bad packet is still read."""
    inner = encode_profile(_profile(distance=6.0, number=33))
    outer = bytearray(encode(1234, inner))
    outer[-1] ^= 1

    reader = PingReader()
    got = reader.feed(bytes(outer))

    assert [p.distance for p in got] == [6.0]
    assert reader.bad == 1


@pytest.mark.parametrize("k", [1, 2], ids=["B", "BR"])
def test_trailing_B_or_BR_waits_without_losing_bytes(k):
    """A feed ending in just 'B' or 'BR' waits for more bytes and still reads the packet when they arrive."""
    wire = encode_profile(_profile(distance=3.0, number=1))

    reader = PingReader()
    assert reader.feed(wire[:k]) == []
    assert len(reader.buf) == k

    got = reader.feed(wire[k:])
    assert len(got) == 1
    assert got[0].distance == 3.0
    assert reader.bad == 0


def test_large_garbage_without_B_leaves_small_buffer():
    """A megabyte of B-free garbage leaves at most one buffered byte and does not prevent reading the next packet."""
    reader = PingReader()
    assert reader.feed(b"\x00" * (1 << 20)) == []
    assert reader.bad == 0 and len(reader.buf) <= 1

    got = reader.feed(encode_profile(_profile(distance=3.0)))
    assert len(got) == 1
    assert reader.bad == 0


@pytest.mark.parametrize("wire", _MALFORMED_PROFILES)
def test_malformed_checksum_valid_profile_counts_bad_without_output(wire):
    """A checksum-valid PROFILE with an invalid payload shape produces no profile and increments bad once."""
    reader = PingReader()
    got = reader.feed(wire)

    assert got == []
    assert reader.bad == 1


@pytest.mark.parametrize("message_id", [0, 5, 6, 1299, 1301, 65535])
def test_other_well_formed_messages_are_skipped_silently(message_id):
    """A valid packet with a non-PROFILE message id is ignored without changing bad."""
    wire = (
        encode(message_id, b"payload")
        + encode_profile(_profile(distance=5.0, number=44))
    )

    reader = PingReader()
    got = reader.feed(wire)

    assert [p.distance for p in got] == [5.0]
    assert reader.bad == 0


def test_truncated_packet_followed_by_complete_packet():
    """A truncated leading packet followed by a complete packet is rejected and the complete packet is read."""
    first = encode_profile(_profile(number=1))

    reader = PingReader()
    assert reader.feed(first[:20]) == []

    got = reader.feed(encode_profile(_profile(distance=8.0, number=2)))
    assert reader.bad == 1
    assert [p.distance for p in got] == [8.0]


def test_largest_allowed_packet_is_read_and_one_byte_more_is_not():
    """A payload of exactly 4096 bytes is accepted; 4097 bytes is taken for a false header."""
    reader = PingReader()
    got = reader.feed(encode_profile(_profile(n=4096 - 26)))
    assert [len(p.strength) for p in got] == [4096 - 26]
    assert reader.bad == 0

    assert reader.feed(encode_profile(_profile(n=4097 - 26))) == []
    assert reader.bad == 1
