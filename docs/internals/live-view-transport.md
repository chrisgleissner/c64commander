# Live View transport

Live View receives the picture and sound of the C64 over the device's Ethernet port or over its
Wi-Fi. This document says how the app chooses, and how each of the two ways works.

## Ethernet or Wi-Fi

**Settings, Play and disk, Connection for Live View** offers Automatic (the default), Ethernet and
Wi-Fi. The Streams card on Home shows the same choice, because it is one setting for all streams
(`src/lib/config/streamLinkSettings.ts`).

Automatic sends the Ethernet start first and lets the device decide. A start over Ethernet leaves
through the wired port whichever address the request came in on, and it fails when that port has no
link or no address, so its answer is the only one needed (`src/lib/streams/deviceStreamControl.ts`):

| Answer to the Ethernet start                                                                                        | Automatic does                                     |
| ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| 200                                                                                                                 | uses Ethernet                                      |
| 503 `Wired Ethernet link is down or has no IP address`, or 500 `No Operational Network Interface` on older firmware | uses Wi-Fi                                         |
| 404 `Network Host Resolve Error` after all attempts of the Ethernet start                                           | uses Wi-Fi: the wired port cannot reach this phone |
| anything else                                                                                                       | reports the failure                                |

Before the start the app looks whether another receiver has the Ethernet stream. Then Automatic uses
Wi-Fi without sending the Ethernet start, and asks the user if both links are in use.

The app chooses when a stream starts, and again when it restarts a stream that went silent. It does
not probe a running stream, so a link that comes back does not interrupt the picture. The badge
beside Listen and Watch names the link in use.

The device can accept an Ethernet start although its packets do not reach this phone, for example
because the wired port is in another network. If no packet of an accepted Ethernet stream has arrived
after 8 seconds, Automatic tries Wi-Fi once (`src/lib/streams/streamLossRecovery.ts`). It does not
take over a stream of another receiver, and it asks for Ethernet again if the device refuses Wi-Fi.

### A stream that is in use

The device sends each stream to one receiver over Ethernet and to one more over Wi-Fi. A start takes
the stream from its receiver, and a stop ends it for whoever has it. The app never does that to
another receiver on its own, on either link:

1. It reads `GET /v1/streams` directly before each start (`src/lib/streams/streamStartCheck.ts`). A
   link is free if the list has no such stream on it, or if its receiver is this app. Over Ethernet the
   device sends either the picture or the debug stream, so each of them counts as in use for the other.
2. If the chosen link is in use, the app names the receiver, says whether the other link is free, and
   offers **Take over**. The agreement holds for one start, on that device, that link and for that
   receiver. If the device does not answer the question, the app does not start the stream.
3. The question and the start are two requests, so another start can come between them. The app reads
   the list once more after the start and reports it if another receiver has the stream then.
4. It reads the list before each stop as well, also when it pauses, changes a setting or cleans up
   after a crash, and leaves a stream that goes to another receiver (`src/lib/streams/streamHolder.ts`).
5. A screenshot from the video stream follows the same rules and never takes a stream over.

In a multicast group a second receiver takes nothing from the first. If the device sends to that group
already, the app only listens, and does not stop the stream afterwards.

Firmware without the list cannot say who has a stream. There the app starts and stops the Ethernet
streams without a question, once each. It remembers for each device that the list is missing, and asks
again after an outage or a change of the firmware.

### Which packets are accepted

A sound packet has no mark that tells the two formats apart. Packed Wi-Fi sound that is played as plain
samples is noise at full volume, and the packets of a stream that has ended can arrive for a while. The
content of a packet cannot settle it, and both network interfaces of a device can be set to one address.
So these rules hold before anything is played:

1. **Port.** Packets of an earlier stream never reach the socket of the next one. On Android the system
   chooses a new port for each start, and the app closes the old socket. If the user has set a port, the
   app uses that port and those 10, 20 and so on up to 90 above it in turn, or a free port that the system
   chooses when another app has the next one (`src/lib/streams/streamPort.ts`). In a browser each link
   has a port: the one that is set for Ethernet, and the one 10 above it for Wi-Fi. An app that was
   closed can leave a stream running, so when the list shows a stream on the other link that comes to the
   new port, the app takes the next one. Picture and sound never share a port. All browsers of one web
   server share its ports, so a browser joins a stream that another one has started and does not end it.
2. **List.** The receiver takes no packet until a start has succeeded and the list shows the stream of this
   app, with the `encoding` that belongs to the link: `raw` or `pcm` over Ethernet, `context` or `rice`
   over Wi-Fi. With another encoding, or none, nothing is played and Live View says why.
3. **Sender.** Then it takes packets from the `source_ip` in that entry only, in the format of that link
   only. When a router or a container network puts another address there, nothing is played, and Live View
   names that address.
4. **Length.** Over Ethernet a sound packet has exactly 770 bytes and a picture packet 780. A sound packet
   over Wi-Fi never has 770 bytes: one that would is sent with one more byte of 0. A packet over Wi-Fi has
   to decode to exactly its last bit, with every sample in the range of 16 bits.
5. **Last check.** Directly before the outputs, packets are held back until three numbers in a row prove a
   stream, and a loud packet whose samples have no relation to each other is left out (`soundGate.ts` in
   front of the web audio player and the analysis, `SoundGate.kt` in front of the `AudioTrack`).

What is left out is handled as lost sound. A gap is filled only from sound that was heard, not from sound
that was left out, came too late, found a full queue or was muted. Each change of the link clears the sound
that waits for the speaker and the sound that gaps are filled from.

Firmware without the stream list has no Wi-Fi streams, so there every packet of 770 bytes is plain sound,
and the port stays the same. A device that has listed its streams once and then answers 404 has failed to
answer; the app does not take that for older firmware.

In a browser, the filter is in the bridge of the web server (`web/server/src/streamBridge.ts`). The app
names the link and the address in a text message on the WebSocket, and reads packets only after the bridge
has answered.

If the app is set to multicast on Android, which only the hardware gate does, it has no port of its own and
starts no stream over Wi-Fi.

### The start over Wi-Fi

1. The destination is one address, never a multicast group. On a phone it is the address that
   `prepareUnicast` returns, with the port of the receiver. In a browser the receiver is the web server of the app, which names its
   own address at `GET /api/streams/address` (`WEB_STREAM_ADDRESS` overrides it, see
   [advanced.md](../advanced.md)).
2. `PUT /v1/streams/<name>:start_wifi` carries the options of the user: `frame_interval` and
   `palette`, or `channel_mode` and `sample_rate`. The defaults are those of the firmware.

The firmware ends the running stream before it starts the new one, so a takeover can fail after the
other stream has ended. The app then reads the list again and says whether that happened.

A stop that fails is repeated for about a minute, also after a device switch, and a start on the same
link cancels the repetition (`src/lib/streams/streamStopRetry.ts`). What is left then is stopped at
the next launch, if the list still names this app as the receiver. Firmware without the list gets one
stop and no repetition. A start that fails is not repeated. The device can still carry out a start that it
has not answered, so the app reads the list again 2 seconds later and stops the stream if it is its own.

The app keeps the device, the link and the destination of every stream that it has started, until the
stop has succeeded. A stop therefore reaches the device that sends the stream, also when the user has
selected another one since.

The app sends stream requests and the network password only to the address that the user selected. The
`source_ip` of the stream list only tells the receiver which packets to accept.

If the app talks to the wired address of the device and the cable is pulled, the app loses the whole
connection, not only the stream, and Automatic cannot help. The device has to be reached under its
Wi-Fi address then, which a device search finds.

A refusal is reported once and not retried: 404 means firmware without Wi-Fi streams, 501 hardware
without them, 503 no Wi-Fi link. If Ethernet could not find the phone and the device then refuses
Wi-Fi too, the app reports the Ethernet answer, because that device has a cable and only the way to
the phone is missing. Demo Mode always uses the Ethernet calls.

### The packets over Wi-Fi

[c64u-stream-spec.md](../c64/c64u-stream-spec.md#streams-over-wi-fi) describes the formats. They are
unpacked where the packets arrive, and what follows is the same for both links: whole frames for the
picture, numbered 4 ms packets of 48 kHz stereo for the sound. So the frame-rate governor, the
statistics, the A/V sync tests and recording need not know the link.

|         | Android                                                                                            | Browser                                     |
| ------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| Picture | `WifiVideoReceiver`: packets are joined on the receive thread and decoded on a thread of their own | `wifiPictureStream.ts`, decoded in a worker |
| Sound   | `WifiSoundReceiver`, on the receive thread, straight into `AudioPipeline`                          | `wifiSoundStream.ts`                        |

When decoding falls behind, only the newest picture is decoded. A picture that the governor does not
want is not decoded at all.

### Lost sound

A lost Wi-Fi packet takes at least 8 ms with it, and one in three takes more. `LostSoundFiller` fills
it as the stream specification says. The concealment for Ethernet,
`AudioPipeline.concealLostPackets`, looks for a period of 1 to 12 ms in what the jitter ring still
holds, which suits a gap of one 4 ms packet and is too short for these. Each stream has one method:
the Wi-Fi receiver passes on sound without gaps, so the Ethernet method finds nothing to do.

### The delay of the sound

A gap keeps its length, so it must not add to the delay. What the speaker has already played as
silence, because the packet after the gap came too late, is left out. The Android app does that where
it fills the gap, on both links: `AudioPipeline.silentPairs` says how much that is. After a gap the
jitter buffer aims for a deeper level, up to 320 ms, and gives it back within about two minutes. The
browser version does it in `AudioMirrorPlayer`, which drops the part of a sound that is overdue. If
the following sounds do not catch up, it starts again with its lead-in of 80 ms.

If the sound keeps breaking up over Wi-Fi, the notice names an update of the Wi-Fi module of the C64
as a possible step. The version of the module cannot be read, so it is only named as a possibility.

## Screenshots

A screenshot comes from `GET /v1/machine:screenshot`, which disturbs no stream. On firmware without that call it is the next
picture of the video stream (`src/lib/screenshot/c64Screenshot.ts`). Only a picture that arrives after
the request counts, so the last picture of a stream that has stopped is never used. If no picture
stream runs, the app starts one for the screenshot and ends it afterwards. Live View does not show
that stream, and it stays on if the user turns Watch on in the meantime. An iPhone or iPad cannot
receive a stream, so there the app sends no start and says that the device needs newer firmware.

## Unicast over Ethernet

Over Ethernet, Live View asks the Ultimate to send its audio and video streams straight to the
phone's own address (unicast). It does not use the multicast groups `239.0.1.64` and `239.0.1.65`, except when
the hardware gate switches the page to them to measure the wire (see below).

### Why unicast

Wi-Fi sends a multicast frame once, at the access point's basic rate, with no acknowledgement and
no retry. The two streams add up to about 3,657 packets per second and 22.8 Mbit/s, and the video is
about fourteen times the volume of the audio.

Measured on 1 November 2026, one access point, one SSID, two phones, the same C64 Ultimate:

|                                                                                | Sent by the Ultimate | Pixel 4 (5 GHz) | Keypad handset (2.4 GHz) |
| ------------------------------------------------------------------------------ | -------------------- | --------------- | ------------------------ |
| Multicast, packets/s received at `wlan0`                                       | 3,657                | 3,600           | 585                      |
| Multicast, Mbit/s received at `wlan0`                                          | 22.8                 | 23              | 3                        |
| Unicast at the video's rate (3,400 packets/s of 780 bytes), packets/s received | 3,400                | not measured    | 3,130                    |

The handset's kernel dropped no packets: they never reached the phone. With multicast and video
streaming, 17.5% of its audio packets were lost and the audio was concealed and audibly damaged;
with audio alone, or with unicast, none were. On the Pixel, multicast with video lost about 2.9% of
the audio, and unicast lost none in a 16 second run.

### What the firmware does

`PUT /v1/streams/{video,audio}:start?ip=<address>[:port]` sends to a single host only after the
Ultimate has found that host's hardware address on its **wired** port
(`software/io/network/data_streamer.cc`). It sends a UDP probe and looks in its ARP table, ten times
at 20 ms intervals, which is about 200 ms. If the table has no entry, the call fails with 404 and
`Network Host Resolve Error`. The port 64 commands (`0xFF20`, `0xFF21`) call the same function and
have the same lookup. The firmware keeps one destination per stream, so one phone at a time can
receive Live View over Ethernet, and one more over Wi-Fi.

A phone whose Wi-Fi radio is dozing answers the probe too late. Measured: a cold phone fails every
time; after the phone has sent ICMP echo requests to the Ultimate the same request succeeds, and
keeps succeeding for minutes. A TCP connection to the Ultimate does not put the phone in the table.

### What the app does

1. `StreamUdp.prepareUnicast(host)` (Android) reads the address this phone uses to reach the
   Ultimate from a connected UDP socket that sends nothing, holds the Wi-Fi radio in low-latency
   mode, and sends up to three ICMP echoes. Unprivileged ICMP is available to every app
   (`net.ipv4.ping_group_range`).
2. The receiver binds a plain UDP socket and sets its destination to `<that address>:<port>`.
3. The session sends `streams/<name>:start?ip=<destination>`. On `Network Host Resolve Error` it
   prepares the path again and retries, up to four attempts 300 ms apart
   (`src/lib/streams/unicastStart.ts`). Other errors are not retried.
4. If the phone's address cannot be read, the receiver falls back to the multicast group and logs a
   warning. Demo Mode keeps its loopback stream.

## The audio guard

A link can be unable to carry both streams. On the handset's 2.4 GHz link, audio is clean on its
own, and loses about 160 packets in the two seconds after the video starts. `AudioLossGuard`
(`src/lib/streams/audioLossGuard.ts`) stops the video when the audio loses 8% or more of its
packets in two consecutive one second windows while both streams run, and the Live View controls say
why. Presenting fewer frames does not help, because every video packet is still received; only
stopping the video stream lifts the load. Starting the video again clears the notice.

## The hardware gate

The gate's `wire` and `av-latency` stages measure the stream from the PC, which can only see the
multicast groups. They set `c64u_stream_transport` to `multicast` in the page, run, and set it back
to `unicast` (`withMulticastTransport` in `tools/hil/merge_gate.mjs`). The app reads the key when a
stream starts and treats any value other than `multicast` as unicast. There is no control for it.
`av-clarity` and the other stages run on the unicast path.
