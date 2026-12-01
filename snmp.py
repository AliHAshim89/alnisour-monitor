"""
Small SNMP v2c client written with the Python standard library only.

It can do two things:
  get(ip, community, oid)   -> read one value
  walk(ip, community, oid)  -> read a whole table (list of (oid, value))
"""
import random
import socket

END = object()  # returned when the device has no value for an OID


class SnmpError(Exception):
    pass


# ---------- encoding (BER) ----------

def _len(n):
    if n < 0x80:
        return bytes([n])
    b = n.to_bytes((n.bit_length() + 7) // 8, "big")
    return bytes([0x80 | len(b)]) + b


def _tlv(tag, payload):
    return bytes([tag]) + _len(len(payload)) + payload


def _int(v):
    n = max(1, (v.bit_length() + 8) // 8)
    return _tlv(0x02, v.to_bytes(n, "big", signed=True))


def _oid(oid):
    parts = [int(x) for x in oid.strip(".").split(".")]
    out = bytearray([parts[0] * 40 + parts[1]])
    for p in parts[2:]:
        chunk = [p & 0x7F]
        p >>= 7
        while p:
            chunk.append((p & 0x7F) | 0x80)
            p >>= 7
        out.extend(reversed(chunk))
    return _tlv(0x06, bytes(out))


# ---------- decoding ----------

def _read(data, pos):
    tag = data[pos]
    length = data[pos + 1]
    pos += 2
    if length & 0x80:
        n = length & 0x7F
        length = int.from_bytes(data[pos:pos + n], "big")
        pos += n
    return tag, data[pos:pos + length], pos + length


def _decode_oid(b):
    first = b[0]
    parts = [min(first // 40, 2), first - 40 * min(first // 40, 2)]
    v = 0
    for c in b[1:]:
        v = (v << 7) | (c & 0x7F)
        if not c & 0x80:
            parts.append(v)
            v = 0
    return ".".join(map(str, parts))


def _value(tag, b):
    if tag == 0x02:
        return int.from_bytes(b, "big", signed=True) if b else 0
    if tag in (0x41, 0x42, 0x43, 0x46):  # Counter32, Gauge32, TimeTicks, Counter64
        return int.from_bytes(b, "big") if b else 0
    if tag == 0x04:
        try:
            return b.decode("utf-8")
        except UnicodeDecodeError:
            return b.hex()
    if tag == 0x06:
        return _decode_oid(b)
    if tag == 0x40:
        return ".".join(map(str, b))
    if tag in (0x80, 0x81, 0x82):  # noSuchObject, noSuchInstance, endOfMibView
        return END
    return None


def _parse(data):
    _, msg, _ = _read(data, 0)
    _, _, pos = _read(msg, 0)          # version
    _, _, pos = _read(msg, pos)        # community
    _, pdu, _ = _read(msg, pos)
    _, rid, p = _read(pdu, 0)
    _, err, p = _read(pdu, p)
    _, _, p = _read(pdu, p)            # error index
    _, vbs, _ = _read(pdu, p)
    _, vb, _ = _read(vbs, 0)
    _, oid, q = _read(vb, 0)
    vtag, val, _ = _read(vb, q)
    value = END if int.from_bytes(err, "big") else _value(vtag, val)
    return int.from_bytes(rid, "big", signed=True), _decode_oid(oid), value


def _request(ip, community, pdu_tag, oid, timeout=1.5, retries=1):
    rid = random.randint(1, 2**31 - 1)
    varbind = _tlv(0x30, _tlv(0x30, _oid(oid) + b"\x05\x00"))
    pdu = _tlv(pdu_tag, _int(rid) + _int(0) + _int(0) + varbind)
    msg = _tlv(0x30, _int(1) + _tlv(0x04, community.encode()) + pdu)
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        s.settimeout(timeout)
        for _ in range(retries + 1):
            s.sendto(msg, (ip, 161))
            try:
                while True:
                    data, _ = s.recvfrom(65535)
                    r_id, r_oid, value = _parse(data)
                    if r_id == rid:
                        return r_oid, value
            except socket.timeout:
                continue
    raise SnmpError(f"no SNMP reply from {ip} (check IP / community)")


def get(ip, community, oid):
    _, value = _request(ip, community, 0xA0, oid)
    return None if value is END else value


def walk(ip, community, base, max_rows=1000):
    """Returns {index: value} where index is the part of the OID after base."""
    base = base.strip(".")
    rows = {}
    current = base
    for _ in range(max_rows):
        oid, value = _request(ip, community, 0xA1, current)
        if value is END or not oid.startswith(base + "."):
            break
        rows[oid[len(base) + 1:]] = value
        current = oid
    return rows
