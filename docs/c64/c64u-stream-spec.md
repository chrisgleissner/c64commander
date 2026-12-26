# C64 Ultimate Data Stream Specification

Source: https://1541u-documentation.readthedocs.io/en/latest/data_streams.html#data_streams

## Overview

The C64 Ultimate provides three primary real-time data streams. All three leave through its built-in Ethernet interface. Firmware with Wi-Fi streams also sends the video and audio streams over Wi-Fi, in the formats that [Streams over Wi-Fi](#streams-over-wi-fi) describes; the sections before it describe the Ethernet streams.

1. VIC Video Stream (ID 0)
2. Audio Stream (ID 1)
3. Debug Stream (ID 2)

All streams are intended for debugging, regression testing, cycle-accurate analysis, and lossless digital capture of video and audio output directly from the hardware, without analog conversion.

## Network Protocol

- **Transport:** UDP (connectionless)
- **Delivery Model:** Best effort, no guaranteed delivery, no retransmission
- **Latency Characteristics:** Minimal, determined by packetization and network stack
- **Control Channel:** TCP socket `64` on the C64 Ultimate for stream control commands

### Addressing Modes

The C64 Ultimate supports three transmission modes, selected implicitly by the destination IP address:

| Mode      | Address Type                | Notes                                         |
| --------- | --------------------------- | --------------------------------------------- |
| Unicast   | Single host IPv4 address    | Recommended when IGMP snooping is unavailable |
| Multicast | 224.0.0.0 – 239.255.255.255 | Requires receiver to join multicast group     |
| Broadcast | Network broadcast address   | Not recommended on shared networks            |

### Multicast Operation Details

- Multicast operation relies on IGMP for group membership management.
- IGMP snooping capable switches selectively forward multicast traffic only to interested ports.
- Without IGMP snooping, multicast traffic is treated as broadcast and floods the LAN.
- IGMP switching is based solely on IP address. UDP port numbers are not considered.
- To receive multiple streams via multicast, distinct multicast IP addresses must be used.

### Practical Recommendation

- Unicast is recommended on home or mixed wired/Wi-Fi networks.
- Multicast is suitable on controlled wired LANs with IGMP snooping enabled.
- Broadcast should be avoided due to unnecessary network load.

## Video Stream (ID 0)

### Stream Purpose

The VIC Video Stream represents the active VIC-II video output window, digitally sampled and transmitted in real time.

The stream does not represent the full physical video output resolution. Instead, it transmits a precisely defined cropped window aligned to reference images used by the VICE test suite.

### Stream Format

- **Packet Size:** 780 bytes
  - Header: 12 bytes
  - Payload: 768 bytes
- **Color Depth:** 4-bit VIC color indices
- **Encoding:** Uncompressed (encoding type = 0)

### Resolution and Cropping Behavior

| Video Mode | Physical Output Resolution | Streamed Resolution |
| ---------- | -------------------------- | ------------------- |
| PAL        | 400 × 288                  | 384 × 272           |
| NTSC       | 400 × 240                  | 384 × 240           |

Cropping details:

- Horizontal cropping: 8 pixels removed from each side (400 → 384)
- Vertical cropping (PAL): 8 lines removed top and bottom (288 → 272)
- Vertical cropping (NTSC): no vertical cropping

### Frame Structure

- **Lines per packet:** 4
- **Packets per frame:**
  - PAL: 272 ÷ 4 = 68 packets
  - NTSC: 240 ÷ 4 = 60 packets

Each packet contains four consecutive raster lines.

### Packet Header (12 bytes)

| Offset | Field            | Description                                      |
| ------ | ---------------- | ------------------------------------------------ |
| 0–1    | Sequence number  | 16-bit LE, increments per packet                 |
| 2–3    | Frame number     | 16-bit LE                                        |
| 4–5    | Line number      | 16-bit LE, bit 15 indicates last packet of frame |
| 6–7    | Pixels per line  | Always 384                                       |
| 8      | Lines per packet | Always 4                                         |
| 9      | Bits per pixel   | Always 4                                         |
| 10–11  | Encoding type    | Always 0 (uncompressed)                          |

### Pixel Data

- **Format:** 4-bit VIC color indices
- **Byte Order:** Little-endian, low nibble first
- **Payload Layout:**
  4 lines × 384 pixels = 1536 pixels = 768 bytes

### VIC Color Mapping (4-bit)

The following RGB colors are only indicative examples. The actual RGB color mapping depends on the configured .vpl VICE palette file.

| Code | Color Name  | RGB Hex |
| ---- | ----------- | ------- |
| 0    | Black       | #000000 |
| 1    | White       | #FFFFFF |
| 2    | Red         | #9F4E44 |
| 3    | Cyan        | #6ABFC6 |
| 4    | Purple      | #A057A3 |
| 5    | Green       | #5CAB5E |
| 6    | Blue        | #50459B |
| 7    | Yellow      | #C9D487 |
| 8    | Orange      | #A1683C |
| 9    | Brown       | #6D5412 |
| 10   | Light Red   | #CB7E75 |
| 11   | Dark Grey   | #626262 |
| 12   | Mid Grey    | #898989 |
| 13   | Light Green | #9AE29B |
| 14   | Light Blue  | #887ECB |
| 15   | Light Grey  | #ADADAD |

### Authentic C64 Display Border Dimensions

Inner screen size is identical for PAL and NTSC: **320 × 200 pixels**

| Mode | Borders (L R T B) | Streamed Resolution |
| ---- | ----------------- | ------------------- |
| NTSC | 32 32 20 20       | 384 × 240           |
| PAL  | 32 32 35 37       | 384 × 272           |

Horizontal borders are symmetric. Vertical borders differ due to PAL timing.

## Audio Stream (ID 1)

### Stream Purpose

The audio stream is sourced after the internal audio mixer and represents the exact digital audio signal delivered to HDMI and the analog audio codec.

### Stream Format

- **Packet Size:** 770 bytes
  - Header: 2 bytes
  - Payload: 768 bytes
- **Samples per Packet:** 192 stereo samples
- **Sample Format:** 16-bit signed, little-endian
- **Channel Order:** Left, Right interleaved

### Exact Sample Rates

Derived directly from hardware clock frequencies:

| Mode | Exact Frequency     | Deviation from 48 kHz |
| ---- | ------------------- | --------------------- |
| PAL  | 47982.8869047619 Hz | −356.52 ppm           |
| NTSC | 47940.3408482143 Hz | −1242.9 ppm           |

Rounded values (47983 / 47940 Hz) are for display only.

### Packet Structure

| Offset | Field           |
| ------ | --------------- |
| 0–1    | Sequence number |
| 2–769  | Audio samples   |

## Debug Stream (ID 2)

### Overview

Firmware requirement: version 3.7 or higher (Ultimate firmware ≥ 1.28).

The Debug Stream provides cycle-accurate tracing of internal bus activity for advanced diagnostics, emulator validation, and hardware-level timing analysis.

### Supported Debug Sources

- 6510 CPU
- VIC-II
- 1541 Drive CPU

Supported combinations:

- 6510 only
- VIC only
- 6510 & VIC
- 1541 only
- 6510 & 1541

### Bandwidth Constraints

- Each debug configuration consumes approximately 32 Mbps.
- Due to the 100 Mbps Ethernet limit:
  - Debug Stream cannot be used simultaneously with the Video Stream.
  - Not all debug combinations can be enabled together.

### Packet Structure

- **Payload size:** 1444 bytes
- **Entries per packet:** 360
- **Entry size:** 32 bits
- **Header:**
  - 16-bit sequence number
  - 16-bit reserved field

### Debug Entry Formats

#### 6510 / VIC

| Bit    | Signal  |
| ------ | ------- |
| 31     | PHI2    |
| 30     | GAME#   |
| 29     | EXROM#  |
| 28     | BA      |
| 27     | IRQ#    |
| 26     | ROM#    |
| 25     | NMI#    |
| 24     | R/W#    |
| 23..16 | Data    |
| 15..0  | Address |

#### 1541

| Bit    | Signal     |
| ------ | ---------- |
| 31     | 0          |
| 30     | ATN        |
| 29     | DATA       |
| 28     | CLOCK      |
| 27     | SYNC       |
| 26     | BYTE_READY |
| 25     | IRQ#       |
| 24     | R/W#       |
| 23..16 | Data       |
| 15..0  | Address    |

### Tooling

- `grab_debug.py` for capture
- `dump_bus_trace.c` for VCD conversion
- Compatible with GTKWave and similar viewers

## Streams over Wi-Fi

`PUT /v1/streams/{video|audio}:start_wifi` starts them (see [c64u-rest-api.md](c64u-rest-api.md)). The Wi-Fi link of the C64 Ultimate carries a fraction of what Ethernet does, so both streams are packed without loss, and they go to one host only: there is no multicast, no broadcast, and no debug stream. Everything is little-endian.

A stream starts at packet number 0, or block number 0 for sound. A change between PAL and NTSC restarts the video stream. The frame number goes on.

`wifiPictureCollector.ts`, `wifiPictureDecoder.ts`, `wifiSoundStream.ts` and `lostSoundFiller.ts` in `src/lib/streams`, and the Kotlin files of the same names, implement this section. `tests/fixtures/streams/wifiStreamVectors.txt` holds pictures and sound packets with the hash of what they decode to.

### Video packets

| Offset | Field                                                                                                                                                                       |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0–1    | Packet number                                                                                                                                                               |
| 2–3    | Frame number. A step of more than one means that the device left frames out, as it does with a frame interval.                                                              |
| 4–5    | Number of this packet within the picture, from 0. Bit 15 marks the last one.                                                                                                |
| 6–7    | 384                                                                                                                                                                         |
| 8      | Last packet only: half the number of lines that the device stored in time, 136 for a complete PAL picture and 120 for NTSC. With 0, the packet repeats an old frame number. |
| 9      | 4                                                                                                                                                                           |
| 10–11  | Encoding: 2                                                                                                                                                                 |
| 12–    | Code. Every packet but the last has 1,440 bytes of it.                                                                                                                      |

A picture is complete when the packets 0 to the last one have arrived. It depends on no other picture. Lines that the device did not store keep their old content. A picture of 240 lines is NTSC, unless a taller one came since the start of the stream.

### Picture code

Pixels are decoded from left to right, lines from top to bottom, always 272 lines. A pixel is four bits, the highest first. `W`, `N`, `NW` and `NE` are the decoded colors around it, 0 outside the picture.

Two tables of 4,096 entries hold the share, of 512, that the next bit is 1. All entries start at 256 in every picture. With `rot(c, k)` as a rotation of 12 bits to the left, `node` as 1 followed by the bits of this pixel that are decoded, and

```
a = W | N << 4 | NW << 8        first table:   a ^ rot(a, 1) ^ rot(a, 9)  ^ node
b = W | N << 4 | NE << 8        second table:  b ^ rot(b, 3) ^ rot(b, 11) ^ node
```

the two entries `p` and `q` give the share `(p + q) >> 1`. An entry of 256 counts as unused, and a start value takes its place. `N` agrees for bit `s` when `(16 | N) >> (s + 1) == node`, and `W` in the same way:

| First condition that holds                   | Start value                  |
| -------------------------------------------- | ---------------------------- |
| `N` and `W` agree, and their bit `s` differs | 300 if `N` has a 1, else 212 |
| `N` agrees                                   | 480 if `N` has a 1, else 32  |
| `W` agrees                                   | 480 if `W` has a 1, else 32  |
| none                                         | 256                          |

After a 1, an entry grows by `max(1, (511 - p) >> 3)` up to 511. After a 0, it shrinks by `max(1, p >> 3)` down to 1.

The arithmetic decoder starts with `range = 0xFFFFFF` and the first three bytes of the code, the first one highest, as `value`. Bytes past the end are 0.

```
bound = (range >> 9) * share
if value < bound:  bit = 1; range = bound
else:              bit = 0; value -= bound; range -= bound
while range < 0x10000:  value = value << 8 | next byte; range <<= 8
```

### Palette packets

With `palette=1` the device also sends its 16 colors to the port of the video stream, after every change and once a second. The packet has 60 bytes: the value 239 in bytes 4–5, encoding 1 in bytes 10–11, and from byte 12 one byte each for red, green and blue. Its bytes 0–1 are not a packet number, so it does not count when packets are missing.

### Sound packets

A block is 8 ms of sound: 384 pairs at 48 kHz, or 192 at 24 kHz. It takes one packet, or two when it does not fit.

| Offset | Field                                                                                                                          |
| ------ | ------------------------------------------------------------------------------------------------------------------------------ |
| 0–1    | Block number. Both packets of a divided block have the same one.                                                               |
| 2      | Bit 0 and 1: straight line prediction for channel 0 and 1. Bit 2: mono. Bit 3: 24 kHz. Bits 4–7: sound format, 0 for this one. |
| 3      | Half the number of the first pair of this packet within the block                                                              |
| 4–     | Bits, the lowest of each byte first                                                                                            |

Every other sound format is unknown: the receiver plays silence for the block and says so. In stereo, channel 0 is left and channel 1 is right minus left. In mono, channel 0 is played on both sides. The device can change between the two with every block.

For each pair, one value per channel follows. A channel starts every packet with the value and the difference 0 and `mean = 1024`.

1. `k` is the number of bits of `mean >> 4`.
2. `q` is the number of 1 bits up to the first 0, at most 8. Below 8, `k` more bits follow and `u = q << k | bits`. At 8, `u` is the next 20 bits.
3. The error is `u / 2` for an even `u`, and `-(u + 1) / 2` for an odd one.
4. The difference is the error, plus the difference before it if the channel uses prediction and this is not one of its first two values. The value is the one before plus the difference.
5. `mean += u - (mean >> 3)`.

A packet ends with the block, or after an even number of pairs once it has 1,424 complete bytes.

### Lost sound

`d` is the block number minus the newest one seen, modulo 65536.

| `d`            | The packet is                                                                           |
| -------------- | --------------------------------------------------------------------------------------- |
| 0              | the second half of a divided block, or a repeated packet                                |
| 1 to 250       | of the next block, or of a later one after a gap                                        |
| 65520 to 65535 | late, and dropped                                                                       |
| anything else  | of a stream that has started again. Nothing is filled, and the sound goes on from here. |

The block number and byte 3 say exactly how much sound is missing. The gap is filled to its full length, so sound and picture stay together:

1. The last 20 ms before the gap, left plus right, are compared with the sound 2 to 80 ms before them. The distance with the largest normalized correlation is the period.
2. The last period is repeated, for left and right alike, and fades to silence over 40 ms.
3. It blends into the next sound over 2 ms.

If the speaker has run dry in the meantime, the listener has already heard part of the gap as silence. That part is left out, in steps of 4 ms, so the fill adds no delay.

## Control Commands

### Command Interface

- **Transport:** TCP
- **Port:** 64

### Commands

| Action         | Command |
| -------------- | ------- |
| Enable stream  | FF2n    |
| Disable stream | FF3n    |

Where `n` is the stream ID.

---

### Parameters

1. Duration in 5 ms ticks (0 = infinite)
2. Destination string (optional)

---

### Examples

```
Enable stream 0 for 1 second:
20 FF 02 00 00 C8

Enable stream 0 indefinitely to 192.168.0.119:
20 FF 0F 00 00 00 192.168.0.119

Disable stream 0:
30 FF 00 00
```
