# Design Decisions

Nov 16, 2026 · @Chris Barlow · updated with decisions 11 to 29

**The ideas are now decisions.** Until today the platform radio, the custom board and the mesh were explorations sitting beside a simpler Stage 2 build. This page locks them, so there is one radio to draw, price and build. Where another document disagrees with this page, this page wins.

Locked means the design work stops going round in circles. It does not mean tested. Nothing is built yet, and each decision below names the test that could still change it.

## What is locked

| # | Decision | Was | Detail in |
|---|---|---|---|
| 1 | **The platform radio is the radio.** Stout, about 220 × 125 × 80 mm, an orange button, a PUSH / OPEN slide switch and a small volume knob on top, a big knob on each side, a shoulder strap | "A design exploration, not a locked decision" | [Platform brief](Pop's%20Radio%20as%20a%20Platform.md) |
| 2 | **Four modes on the Mode knob:** Talk, Radio (FM), Radio (Internet) and Play. The family chooses which appear. The mesh is not a mode | Talk was the plan; the rest were ideas | [Platform brief](Pop's%20Radio%20as%20a%20Platform.md#modes-at-launch) |
| 3 | **One custom board.** A main board and three small boards cut from one panel, assembled and tested by the factory | Hand-wired breakout modules | [Cost-down report](../reports/Custom%20PCB%20and%20cost-down.md#the-custom-board) |
| 4 | **The parts** (revised by 13 to 16)**:** ESP32-S3-WROOM-1-N16R8, ES8388 codec, NS4150B amp on a 5 V rail, analog MEMS mic, RDA5807M FM, three EC11 encoders, IP5306 charger, one 18650 cell, two USB-C ports, a pin expander. The tilt sensor is a plug-in | "Not priced yet" | [Part choices](../reports/Custom%20PCB%20and%20cost-down.md#part-choices) |
| 5 | **The screen is monochrome: a 2.4 inch TFT showing black and white only,** with a dimmable backlight, for the first boards. It plugs in, so a different panel can replace it | "Not chosen yet" | [The screen](Pop's%20Radio%20as%20a%20Platform.md#the-screen-chosen-for-the-first-boards) |
| 6 | **The talk button is a printed orange cap over a tactile switch** | An arcade button | [Cost-down report](../reports/Custom%20PCB%20and%20cost-down.md#cost-down-levers-ranked) |
| 7 | **Mesh is option C: a co-processor.** A Heltec HT-CT62 runs unmodified Meshtastic joined to the main chip by a serial line. Revised by 14: it sits on a plug-in card | Three options on the table | [Meshtastic](../reports/Custom%20PCB%20and%20cost-down.md#meshtastic) |
| 8 | **The mesh is connectivity, always on, and every built Pop's Radio takes part.** It is a second way to connect beside Wi-Fi, and there is nothing for Pop to do with it. Each radio passes other people's messages along as well as its own. Revised by 14: a bare kit joins when its owner adds the mesh card | On only when docked or when Wi-Fi was down; not passing messages on | [Below](#the-mesh-always-on) |
| 9 | **Two ways to buy: a built radio or a kit.** Revised by 13: the kit is a base with cards to add. The plans stay free for anyone building for their own family | "Parts kit" was one line in a table | [Below](#how-people-get-one) |
| 10 | **Modules for the first few, the custom board from then on.** Stage 2a builds the radio from modules to prove it; Stage 2b is 10 boards, then 100 kits | Stage 2 was a one-knob radio for NZ$35 to 50 | [Roadmap](#the-order-of-work) |
| 11 | **The case comes two ways: 3D printed or plywood.** Both plans are free. A finished plywood box can be bought with a kit | A 3D printed case only | [Below](#the-case-printed-or-plywood) |
| 12 | **4G is a plug-in board, for homes without Wi-Fi.** The modem, SIM holder and antenna sit on a small fifth board that plugs into a socket on every main board, so any radio can take one, then or later | A modem soldered on at the factory, for a separate LTE version | [Below](#4g-a-plug-in-board) |
| 13 | **A cheap base that opens up.** Every radio has Talk, FM, Wi-Fi and Bluetooth Low Energy. Everything else plugs in, with no soldering. About NZ$33 to make at 1,000 | One board with everything on it, about NZ$45 | [Below](#the-modular-base) |
| 14 | **Mesh is a plug-in card, fitted to every built radio.** A bare kit does not include it | The mesh chip on every main board | [Below](#the-modular-base) |
| 15 | **Standard sockets inside:** two card bays in the mikroBUS shape, two Qwiic sensor sockets, a badge add-on socket, a pin header, and screw points in the case | One socket, for 4G | [Below](#sockets-and-cards) |
| 16 | **Two USB-C ports: Power and Data.** Data takes a keyboard, a USB stick or a computer. It cannot drive a screen | One port | [Research](../reports/Modular%20platform%20and%20base%20unit%20cost.md#the-second-usb-c-port-and-the-external-screen) |
| 17 | **The big screen is a web page, and then casting.** The radio serves a page on the home Wi-Fi. Casting to a Chromecast or Google TV comes second, internet radio first. Talk is never cast | An external screen on USB-C | [Research](../reports/Modular%20platform%20and%20base%20unit%20cost.md#the-second-usb-c-port-and-the-external-screen) |
| 18 | **"Bluetooth keyboards", not "Bluetooth".** Low Energy keyboards pair. Speakers, headphones and hearing aids do not; Bluetooth audio may come later as a card | "Bluetooth connectivity" | [Research](../reports/Modular%20platform%20and%20base%20unit%20cost.md#bluetooth-and-the-keyboard) |
| 19 | **Typing messages with a keyboard.** Over the mesh first; a text message is added to the service's protocol for the family app. Nothing changes for Pop | Not planned | [Research](../reports/Modular%20platform%20and%20base%20unit%20cost.md#bluetooth-and-the-keyboard) |
| 20 | **4G now, 5G when it is cheap.** The second card bay is generic, so a later modem fits | "A 4G or 5G modem" | [Research](../reports/Modular%20platform%20and%20base%20unit%20cost.md#mobile-data-4g-now-5g-later) |
| 21 | **Two audiences, two rooms.** The front page is Pop's. Tinkering has its own page. The line: the radio his younger self would have opened | One audience | [Research](../reports/Modular%20platform%20and%20base%20unit%20cost.md#brand) |
| 22 | **Open hardware, with the promises kept in hardware.** The red light is wired to the microphone's power and is never optional. Built radios have their firmware locked to our key; kits do not. The kids' mini phone has no sockets | Promises kept by firmware | [Research](../reports/Modular%20platform%20and%20base%20unit%20cost.md#safety-and-trust) |
| 23 | **Open to add to, not open to copy.** The socket page is published for anyone to make and sell cards. The radio's own design and firmware stay non-commercial | Everything non-commercial | [Research](../reports/Modular%20platform%20and%20base%20unit%20cost.md#licence) |
| 24 | **A 4G hotspot, with a screw-on antenna.** With the 4G card fitted, the radio can share its mobile data over Wi-Fi, and a bigger antenna screws onto a socket on the case for homes with weak coverage. 5G comes later, in the same bay. Revised by 29: the socket comes with the card | 4G for the radio's own use only | [Below](#the-4g-hotspot) |
| 25 | **"Up and about": a daily sign of life, in software.** The radio tells the family when it has first been used each day, and nudges them if it has not. Off until Pop agrees, switched on at the radio, and shared both ways | Battery, online and last seen only | [Below](#looking-out-for-pop) |
| 26 | **Sensors as plug-ins.** On the table: tilt, temperature and humidity, light, air quality, and a presence radar. Which are released first is not decided. The presence radar only if a trial with Pop says it is welcome | No sensors beyond tilt | [Below](#looking-out-for-pop) |
| 27 | **Sensing the body is a different device.** Pop's Radio will not detect falls, measure breathing or heart rate, listen, watch, or send a location | Not stated | [Below](#looking-out-for-pop) |
| 28 | **A ham radio card, for tinkerers with a licence.** A 2 m card for card bay 2: hold the orange button to talk, radio to radio, with no internet. Fits any Pop's Radio, kit or built. Ham mode appears only once a callsign is entered, and it is never bridged to the family's channels | Not planned | [Below](#the-ham-radio-card) |
| 29 | **Space for two aerial sockets on the back:** MESH and 4G / HAM, one per card bay. Each hole is plugged until a card's socket goes in. The SMA socket, its lead and a small aerial come with each card, so a bigger aerial, or a cable to a window or the roof, can be screwed on | One threaded socket on the case, for 4G | [Below](#aerial-sockets) |

Not changed: the [service design](Walkie-Talkie%20Service%20Design.md), Stage 1 on the two R1s, hold to talk, PUSH / OPEN, encryption, no subscription for the hardware, and "this is not an emergency alarm".

## The modular base

**Decided on the evidence in the [research report](../reports/Modular%20platform%20and%20base%20unit%20cost.md).** The radio is a cheap base that anyone can open and add to. Pop never sees a socket: they are inside, behind a back panel held by screws.

| | To make, 1,000 | To make, 100 | Suggested price |
|---|---|---|---|
| **Base kit:** Talk, FM, Wi-Fi, Bluetooth keyboards, three knobs, screen, two USB-C | about NZ$33 | about NZ$44 | NZ$59 to 69 |
| Mesh card | about NZ$15 | about NZ$19 | NZ$29 |
| 4G card | about NZ$26 | not costed | NZ$45 to 55 |
| Ham radio card | not costed | not costed | Plans first |
| Base with the mesh card fitted | about NZ$48 | about NZ$62 | |
| Built radio, hardware (estimate) | about NZ$105 to 115 | about NZ$120 to 130 | Not set |
| Built radio, with one channel paid for life | about NZ$130 to 140 | about NZ$145 to 155 | Not set |

Including GST, before the case, speaker and cell for the kit lines. List prices and estimates, not quotes. The built-radio lines add a speaker, a cell, a printed case, a strap, about 30 to 45 minutes of assembly and a box; the case and the labour are estimates and have never been priced.

- **Being modular costs about NZ$3 a radio.** A base with the mesh card is NZ$48 against NZ$45 for the same parts on one board.
- **It ties up less cash.** A thousand bases is about NZ$33,000, and cards are ordered as they sell.
- **The floor is about NZ$31,** mains only. Below that, the knobs or the screen go.

### Sockets and cards

| Socket | What plugs in |
|---|---|
| **Card bay 1** (mikroBUS shape) | The mesh card. Or any of the 1,700 or so "Click" cards |
| **Card bay 2** (mikroBUS shape, with a battery feed) | The 4G card, or a later 5G one. Or the ham radio card. Or any Click card |
| **Two sensor sockets** (Qwiic / STEMMA QT) | Sensors and small displays, on a cable. Which sensors come first is not decided |
| **Two aerial positions** on the back | MESH and 4G / HAM. Each card comes with its own socket |
| **Badge socket and pin header** | Badge add-on cards, and jumper wires for experiments |
| **Screw points in the case** | Somewhere to fix what was added |
| **USB-C: Data** | A keyboard, a USB stick, a computer |

- **Built radios ship with the mesh card fitted,** so every radio a family buys is still a link in the mesh.
- **A pin expander goes on the board from the start,** because the main chip runs short of pins.
- **What was dropped:** a screen on the USB-C port, Bluetooth audio, and 5G for now.

## The mesh: always on

**What it is.** A second radio in every built Pop's Radio, on a plug-in card, on 915 MHz, that needs no internet, no Wi-Fi and no mobile network. Radios within range of each other pass short text messages along, hop by hop. It uses [Meshtastic](https://meshtastic.org/), so it can join a mesh that is already there, as in Wellington.

![Eleven houses on a simple map, each with a Pop's Radio. With the internet down, a message from Chris reaches Pop's radio in three hops through two neighbours' radios](../images/mesh-map.svg)

*How it might look. Every house with a Pop's Radio is a link in the chain. A drawing, not a coverage map: real range depends on hills, walls and where the radio sits.*

**Why always on.** A mesh is only as good as the number of radios in it and how often they are awake. A radio that sleeps its mesh until the Wi-Fi fails is no help to the neighbour whose Wi-Fi failed first. So every Pop's Radio keeps its mesh radio on and passes messages along, whether or not its own family ever sends one. Each radio sold makes the mesh a little better for everyone.

**What it does.**

- **Messages when the internet is down.** A short text from the family shows in large type with a chime.
- **Nothing for Pop to do.** The mesh is not a mode on the knob, and Pop never sets it up, switches it on or sends anything with it. It is a second way for the radio to connect, and the radio uses it by itself. The orange button stays talk only.
- **Best efforts, not a promise.** A message gets through if there is a chain of radios between the two homes. Sometimes there will not be.

**What it does not do.**

- **It does not carry live voice.** The [relay report](../reports/Walkie%20talkie%20without%20central%20relay.md#radio-mesh-cannot-carry-pops-voice-to-the-next-town) showed why. Hold to talk still needs Wi-Fi or mobile data.
- **It is not an emergency service.** In an emergency, call 111.
- **It cannot hear anything.** The mesh chip has no wire to the microphone.

**Settings this changes.** These replace the "quiet node" settings first suggested in the cost-down report.

| Setting | Locked value | Why |
|---|---|---|
| What Pop does | Nothing | It is connectivity, not a mode |
| Role | Client: passes messages along | Every radio is a link in the chain |
| Power | On all the time, on the stand and on battery | A sleeping radio is a gap in the mesh |
| Family messages | The family's own channel with its own key | Strangers on the public channel never reach Pop's screen |
| Other people's messages | Passed along, never shown | Pop's screen only ever shows the family's channel |
| Location | Never sent. The board has no GPS | A radio by the bed should not publish where it is |
| Name on the mesh | A nickname, not Pop's real name | Node names are public |
| Bluetooth on the mesh chip | Off | One less radio to pair; setup goes through the main chip |
| What we call it | "Mesh". The docs say it works with Meshtastic | Meshtastic's trademark rules |

**What always on costs.**

- **Battery.** About 3 days off the stand on a 3000 mAh cell, against about 13 days with the mesh off (both estimates, in the [report](../reports/Custom%20PCB%20and%20cost-down.md#settings-for-a-family-radio)). The radio lives on its stand, so this mostly matters in a power cut, which is also when the mesh matters most. Measure it on the bench.
- **Money.** The mesh chip and antenna are about NZ$14 of each kit, the dearest part on the board.
- **A busier mesh.** Hundreds of new relaying radios in one city can crowd the channel. Match the local mesh's settings, keep the hop limit at Meshtastic's default of 3, and talk to the local mesh group before a large batch ships there.

**One exception.** The kids' mini phone has no mesh chip. An open mesh breaks "no strangers, ever".

## How people get one

| | Free plans | Kit | Built radio |
|---|---|---|---|
| Who it is for | Makers building for their own family | Families who can use a screwdriver, schools and community workshops | Everyone else |
| What you get | Parts list, board files, a case to print or to cut from plywood, firmware | The base: all four boards assembled, tested and loaded, the screen, cables, the FM aerial, a setup card. Cards for mesh and 4G are extra | A finished radio, charged and paired, ready for Pop |
| What you add | Everything | A case (make ours from the plans, or buy it made), a speaker and an 18650 cell | Nothing |
| Soldering | Yes, 2 to 3 hours | None. A screwdriver job | None |
| Price | Parts from about NZ$61 | Base NZ$59 to 69. Mesh card NZ$29. 4G card NZ$45 to 55 (suggested) | Not set. Kit plus case, speaker, cell, assembly and a test |
| Channels | Run your own service, or buy channels | Bought from the [price list](Walkie-Talkie%20Service%20Design.md#prices-kept-simple) | Come with the set, paid for life |

- **Same board, same firmware, same service.** A kit radio, a built radio and a home-wired radio can all share a channel, and all take part in the mesh.
- **Why the cell is left out of the kit.** Lithium cells are awkward to air-freight and cheap to buy in New Zealand.
- **Where the money comes from.** A margin on kits and built radios, extra channels, and the family app. The hardware never needs a subscription.
- **Selling either one commercially needs a licence** from us ([COMMERCIAL.md](../COMMERCIAL.md)). Building for your own family never does.

## The case: printed or plywood

**A kit needs a case, and not everyone has a 3D printer.** So there are two, and the same boards fit both.

| | 3D printed | Plywood |
|---|---|---|
| What it is | The sage green case in the concept pictures, in two halves, with rounded corners | A box of six flat panels with finger joints, about 6 mm thick, the same 220 × 125 × 80 mm outside |
| The free plan | Files to print (STL and STEP) | A one-page drawing to cut by hand, and a cutting file (SVG and DXF) for a laser cutter or CNC router |
| Tools | A 3D printer, or a library or makerspace that has one | A laser cutter, or a fretsaw and a drill. Wood glue and sandpaper |
| Or buy it made | A printed case | A finished box: glued, sanded and oiled, with the holes cut and the back panel left to screw on |
| Price | Not set | Not set |

- **Small parts are printed either way.** The two big knobs, the volume knob and the orange button cap come with a bought case, or are printed from the plans.
- **The back panel screws on.** The boards, speaker and cell go in from the back, and the cell can be changed later.
- **Why plywood.** It suits a school workshop or a shed, it needs no printer, and a wooden radio by the bed looks like furniture, not a gadget.
- **A first proposal.** The plan is not drawn. The 6 mm thickness, the joints and the finish are starting points, to be settled by building one.

## 4G: a plug-in board

**For homes with no Wi-Fi, or where it is too unreliable to trust.** Any Pop's Radio can talk over mobile data instead: plug in the 4G board, put in a SIM, and it works. Nothing else changes for Pop.

- **A fifth small board.** It carries an A7670G LTE modem, a SIM holder and a 4G antenna, and is cut from the same panel as the other four. Every main board has a socket for it.
- **Any radio, any time.** A family can order it with a kit or a built radio, or add it later if their Wi-Fi goes. It is a screwdriver job, no soldering.
- **Every main board is ready for it.** The modem draws bursts of current far above the rest of the radio, so its power feed comes straight from the cell, with a large capacitor beside the socket. It is designed in on every board, whether or not a modem is ever fitted.
- **Wi-Fi first.** If both are there, the radio uses Wi-Fi and keeps 4G as a fallback.
- **It works with the mesh, not instead of it.** 4G carries voice; the mesh carries short text when everything else is down.

| | |
|---|---|
| Cost to make | About NZ$26 at 1,000: the modem from US$12.30, the SIM holder, antenna, board and socket (estimate from the cost-down report's LTE figures) |
| Suggested price | About NZ$45 to 55, on the same margin as the kit. A suggestion, not set |
| Mobile plan | Paid by the family, separate from channels. The radio uses about 110 to 200 MB a month; a prepay plan such as Skinny at $8 per 4 weeks covers it, about $104 to $120 a year |
| Networks | LTE Cat-1, every New Zealand band including 700 MHz. 3G is switched off here, which data-only voice does not need |
| Battery | Shorter off the stand: about 2 days with the mesh always on, against about 3 on Wi-Fi (estimate) |

- **Its own certification, probably.** The 4G version emits differently, so it is likely its own declaration. Ask RSM whether a board the family plugs in themselves changes that.
- **Not in the parts pictures.** They show the standard radio.

## The 4G hotspot

**For homes where a phone gets little or no signal.** With the 4G card in, the radio becomes a small Wi-Fi hotspot, and a stronger antenna screws on outside the case to pull in a signal a phone cannot.

- **A threaded socket on the case.** It comes with the 4G card and fits the 4G / HAM position on the back (decision 29). A small antenna comes with the card; a bigger one, or one on a cable to a window or the roof, screws on in its place.
- **A light hotspot.** Enough for messages, email and calls. Not for video: the modem and the main chip are both slow by broadband standards.
- **The point is Wi-Fi calling.** A phone with no signal joins the radio's Wi-Fi and makes ordinary calls over it.
- **It is not a cell base station.** Anything that rebroadcasts mobile signal needs the network operator's approval in New Zealand, because the operators hold the licences ([RSM](https://www.rsm.govt.nz/business-individuals/buying-electrical-and-electronic-products-in-new-zealand/mobile-phone-boosters), [TCF](https://www.tcf.org.nz/digital-living/mobile-boosters)). The radio only uses the network as any phone does.
- **The family switches it on,** from their phones. Pop does nothing, and Talk always comes first.
- **It needs a bigger mobile plan.** The radio alone uses about 200 MB a month. A hotspot uses whatever is connected to it.
- **5G later.** The bay is generic, so a 5G card can replace the 4G one when the modems are cheap.

## Aerial sockets

**Space for two sockets on the back; each card brings its own.** The case has two marked positions, **MESH** and **4G / HAM**, one for each card bay. Each is a hole with a plug in it until a card's socket goes in. The socket, its short lead to the card and a small aerial come in the box with the card. A bare base has two plugged holes and no sockets. Once a socket is fitted, an aerial is always on it: the plug is for the hole, never for the socket.

**Each socket takes the small aerial or a bigger one.** Unscrew one and screw on the other: the small aerial from the box, a bigger aerial, or a cable to one in a window or on the roof. The FM aerial stays in the strap, and Wi-Fi uses the aerial on the main chip, inside the case.

- **One connector: SMA.** The usual one for 4G and 915 MHz aerials. Not RP-SMA, the Wi-Fi look-alike that does not mate properly; the parts list says so.
- **Both case plans have the positions.** A hole with a printed plug in the printed case, and a drilled hole with a plug in the plywood one, each sized for an SMA bulkhead socket.
- **One aerial per band.** 915 MHz, 4G and 2 m each need their own, which is why the positions are labelled.
- **Built radios come with the MESH socket and its small aerial fitted,** since every built radio has the mesh card. The small aerials sit on the back, so choose short, flexible ones: a knock at the bedside should bend the aerial, not the socket.
- **Why not one socket for everything.** New Zealand's mesh band, 915 to 928 MHz, overlaps the receive side of the 900 MHz 4G band from 925 MHz, so no small filter can split the two onto one aerial. One socket per bay keeps it simple. 4G and ham share theirs because they never go in together.
- **Pop does nothing.** The family or an installer fits a bigger aerial. Nothing changes on the screen or the knobs.

**Why the mesh gets one.** A radio by the bed reaches a few houses. The same radio with an aerial in a window or on the roof could reach across the suburb, and every radio is a link in the chain, so one good aerial helps the whole neighbourhood. It stays legal: the mesh chip puts out 21 dBm, so a modest 3 to 6 dBi aerial is well under the 1 W EIRP the 915 MHz band allows.

**Choosing an outside aerial.**

| Option | Who fits it | Note |
|---|---|---|
| The small aerial from the box, on the back | Comes fitted | The default |
| A window aerial on a suction cup, on a short cable | The family | No ladder and no earthing, and most of the gain |
| A roof aerial | An installer | Needs earthing and a surge arrester |

- **Keep cables short.** Thin cable such as RG-58 loses roughly 0.5 dB a metre at 900 MHz, and more at 4G frequencies, so a long thin run can undo what a roof aerial gains. Use low-loss cable, such as LMR-240, for anything longer than a few metres.
- **For a radio that stays on its stand.** The strap means Pop can pick the radio up, and a cable ties it down. Route the cable behind furniture so it is never a trip hazard and cannot pull the radio off the table.
- **Never leave a socket empty.** When an outside cable comes off, screw the small aerial back on. A mesh or ham card transmitting with nothing on its socket can damage its radio chip. Wi-Fi still carries voice meanwhile.
- **Take the strain off the socket.** Fix an outside cable at the radio end with a right-angle plug and a clip, so a tug never lands on the socket.
- **Not costed.** The socket and lead add a little to each card.

## The ham radio card

**For tinkerers with an amateur licence.** A card for card bay 2 that makes the radio a 2 m ham radio: hold the orange button to talk, radio to radio, with no internet, no server and no mesh. It fits any Pop's Radio, kit or built, and is for an owner who has a callsign. This is a design proposal and hasn't been tested.

- **What is on it.** A ready-made 1 W VHF walkie-talkie module, such as NiceRF's SA818S, a filter after it, and a lead to the antenna socket. The module is set up over a serial line and keyed by one pin ([NiceRF](https://nicerf.com/walkie-talkie-module/walkie-talkie-module-sa818s-ce.html)). Its audio goes in and out on the bay's analog and PWM pins, so the card needs nothing a mikroBUS bay does not already have, as long as the bay's analog pin reaches one of the main chip's analog inputs.
- **Bay 2, because of the current.** NiceRF gives 650 to 750 mA while transmitting at full power. Bay 2 has the battery feed beside it, built for the 4G modem's bursts. So a radio takes the ham card or 4G, not both. The mesh stays in bay 1.
- **Its own socket.** The socket, lead and a short aerial come with the card and fit the 4G / HAM position on the back, which is free when there is no 4G card. A bigger aerial, or a cable to one on the roof, screws on in its place.
- **A 70 cm version.** The same card with the UHF module, the SA818S-U, covers the 70 cm band.
- **Clean on air.** Check the module's harmonics on the bench before it goes on air, and plan for a low-pass filter on the card.
- **Not costed.**

**The owner's licence.** New Zealand amateurs work under the amateur radio general user licence, which needs a General Amateur Operator's Certificate of Competency and a callsign, both through an Approved Radio Examiner ([RSM](https://www.rsm.govt.nz/licensing/frequencies-for-anyone/amateur-radio-operators), [RSM](https://www.rsm.govt.nz/licensing/how-do-i/get-a-certificate-callsign)). The 2 m band is 144 to 148 MHz.

| On the radio | With the ham card |
|---|---|
| The Mode knob | A **Ham** mode, shown only once a callsign is entered on the radio's web page. The family's own modes do not change |
| The orange button | Hold to transmit, let go to listen, as in Talk |
| The Select knob | A list of channels the owner sets: simplex frequencies and local repeaters, each with its offset and tone |
| The screen | The channel's name and frequency, and the owner's callsign |
| PUSH / OPEN | Stays on PUSH. OPEN does nothing in Ham mode, so the radio never transmits unless the button is held |
| A stuck button | Transmitting stops after three minutes, and starts again only when the button is let go and pressed |
| The red light | On whenever the microphone can hear, as always |

**The lines it does not cross.**

- **Any Pop's Radio, kit or built.** The licence belongs to the person, not the radio, so the callsign is the gate: without one, Ham mode never appears. A built radio sold with the card fitted is probably its own declaration, as with 4G.
- **No bridge to the family's channels.** Ham mode talks to other ham radios only. Nothing heard on air goes to the family's channels, and nothing from the family goes on air. A bridge would put people without a licence on air, and take the family's voices out of encryption.
- **Open on air.** Anyone in range can hear ham radio, and the card does not encrypt. Talk on the family's channels stays encrypted.
- **Plans first.** The card's design is published for anyone to build. Whether we sell it is a question for RSM, with the other cards.

## Looking out for Pop

**Decided on the evidence in the [research report](../reports/Looking%20out%20for%20Pop.md).** The radio can help the family look out for Pop in two small ways. Anything that senses his body belongs to a different device.

| Level | What it is | Decision |
|---|---|---|
| 1. Signs of life | Software only. "Up and about" the first time the radio is used each day; a nudge to the family if it has not been used by a time they set | **Build it** (25) |
| 2. The room | Plug-in sensors: tilt, temperature and humidity, light, air quality, and a presence radar. The order is not decided; the radar waits for a trial with Pop | **Offer as plug-ins** (26) |
| 3. The body | Fall detection, breathing, heart rate, listening, cameras, location | **Not this device** (27) |

**The rules, written from Pop's side.**

1. **Off until Pop says yes.** Switched on at the radio, with Pop there.
2. **The radio says what it shares,** out loud and on its card.
3. **What is plugged in is what is shared.** Unplug a sensor and it shares nothing.
4. **Never the microphone.**
5. **A line, not a log.** Today's tick and the room's temperature, with a week of history at most.
6. **Sealed to the family.** The service passes it on and cannot read it.
7. **Words that do not overclaim.** "Used at 8", "not used yet", "16 degrees". Never "safe", "OK" or "fallen".
8. **It works both ways.** Pop's radio shows that the family's radios were used too.
9. **Not on the kids' mini phone.**

- **It is still not an emergency alarm,** and it only sees the room the radio is in.
- **It lives in the family app's care screens,** not on the front page, and is never a charge on the radio.
- **Off in rest homes by default.** An organisation watching a resident is not a family.
- **Level 3 is a different device.** If it is ever made, it is its own product with its own approvals. It is not a card for this radio.

## What it saves

All figures include GST and leave out the case, speaker and cell. They are list prices and estimates from November 2026, not quotes.

| Build | Per radio | Soldering | Against the cheapest module build |
|---|---|---|---|
| Modules, mesh on a bare HT-CT62 | about NZ$61 | 2 to 3 hours | |
| Modules, mesh on a ready-made Heltec V3 board | about NZ$103 | 2 to 3 hours | NZ$42 more |
| All on one board, batch of 100 (superseded) | about NZ$58 | None | NZ$3 less, and the hours |
| All on one board, batch of 1,000 (superseded) | about NZ$45 | None | NZ$16 less (about a quarter), and the hours |
| Modular base with the mesh card, batch of 100 | about NZ$62 | None | About the same, and the hours |
| Modular base with the mesh card, batch of 1,000 | about NZ$48 | None | NZ$13 less (about a fifth), and the hours |

The saving in parts is modest. The saving in time is the point: 100 radios from modules is 200 to 300 hours of soldering, and every joint is a place for a fault.

## The order of work

| Stage | What | Status |
|---|---|---|
| 1 | Prove the idea on two Rabbit R1s | Now |
| 2a | Build the platform radio from modules: three knobs, the TFT, FM, the tilt sensor and the mesh chip on a breadboard, then in a printed case and a plywood one. A week with Pop | Next |
| 2b | The custom board. Ask RSM about owner-fitted cards and count the pins and power first. Then draw it once, with the card bays and sockets, get a real quote, build 10, test with Pop, then 100 kits | After 2a |
| 3 | Family app for iOS and Android | Later |
| 4 | A direct path between homes | Only if trials show the need |
| Later | Certify, then a batch of 1,000 and built radios on sale | After the first 100 kits |
| Later | Kids' mini phone, from the same board without the mesh chip | Idea |
| Later | Approved apps from other people | Idea |

## Still to prove

Locking a decision does not make it true. Each of these could reopen one.

| Test | Could change |
|---|---|
| Pop in front of the simulator, then a module-built radio | Decisions 1 and 2: whether more than Talk helps or confuses |
| The TFT in daylight and at the bedside | Decision 5 |
| The printed cap over a tactile switch, under Pop's palm | Decision 6 |
| The HT-CT62 serial link on a breadboard | Decision 7 |
| Battery life with the mesh always on | Decision 8 |
| Mesh range from the small aerial on the back, inside a house | Decision 8, and how many homes need a bigger aerial |
| FM reception with the wire in the strap | Whether FM stays |
| A plywood box built from the plan, with the boards in it | Decision 11: panel thickness, the joints, whether the knob shafts and the screen reach through, and how the speaker sounds in wood |
| A 4G board in a radio, on battery, in a house with weak signal | Decision 12: the power feed, whether the small aerial on the back is enough, and battery life |
| The mesh and 4G together in one radio: does 4G still work on the 900 MHz band while the mesh transmits? | Decision 12, and how far apart the two sockets need to be |
| RSM's view on a 4G board the family plugs in | Decision 12, and whether it can be sold as an add-on |
| RSM's view on radio cards the owner fits | Decisions 13 and 14: whether cards can be sold separately |
| Pins and power counted on paper, with both bays, the sockets and a keyboard | Decision 15 |
| A Low Energy keyboard typing on the screen, and the web page on a phone | Decisions 17 to 19 |
| Casting internet radio from the chip, beside voice | Decision 17 |
| MIKROE's terms for the mikroBUS name | Decision 15 |
| Asking Pop whether he wants "Up and about", and whether he likes seeing the family's | Decision 25: whether it is built at all |
| A trial of the presence radar with Pop | Decision 26: whether it is ever offered |
| Medsafe's view on where wellbeing ends | Decisions 25 to 27: the words the site may use |
| The hotspot on a dev board: speed, a Wi-Fi call over it, and voice running beside it | Decision 24 |
| How much antenna gain the modem's approval allows | Decision 24: which antennas can be offered |
| A real quote from JLCPCB and Heltec | Every price here |
| RSM's view on kits, and testing in the 915 MHz band | Decision 9, and when kits can be sold |
| Legal advice on Meshtastic's GPL protobufs | Direct messages and voice clips over the mesh |
| The ham card on a breadboard, with a licensed operator: audio through the bay's pins, harmonics on a spectrum analyser, and range from inside the case | Decision 28 |
| Whether bay 2's analog pin can reach one of the main chip's analog inputs | Decision 28, and the pin count for decision 15 |
| RSM's view on selling a card for amateurs | Decision 28: plans only, or a card from us |
| Mesh range with its aerial on the back, in a window and on the roof | Decision 29: how much an outside aerial is worth |
| Both case plans with the two positions, plugged and with sockets fitted | Decision 29 |
