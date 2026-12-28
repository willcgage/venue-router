# Venue Router

A web console that shows what every screen in a building is displaying and traces each picture back to its source. It is built for a Blackmagic Videohub router and an ATEM switcher, and designed so volunteers can read it without understanding a routing table. Neither is required: a building with only one of them, or with neither, can still use it to keep the record of its devices, screens, spaces and cabling. See "A building without a main router or switcher".

There is no installer yet. See [Download and install](#download-and-install) for the steps to set it up by hand.

**It watches, with four exceptions.** Out of the box, nothing in this project changes a route, a lock, a recording or any other setting on a device. The third exception is off until an Engineer turns it on for a space: see "Changing a screen on the live system". Routers and switchers are listened to, and recorders are only asked for their status. Every ten seconds a router is also asked the protocol's own "are you there" question (`PING`), which changes nothing. Routing changes made in the page are pretend in Sandbox. In Live they are refused, except for an Engineer who has signed in, who can change router outputs after confirming each one: see "Changing the live router as an Engineer". The exception is names: an engineer who has entered the PIN can send new port names to the main router and new input names to the main switcher from the Ports page, after reviewing and confirming them. See "Renaming on the router" and "Renaming on the switcher" below. The other exception is restarting a recorder: an engineer who has entered the PIN can restart a HyperDeck from the Devices page, after confirming. See "Restarting a recorder" below.

## What it does

- **Overview**: says whether every screen matches a saved "Normal service", and lists the ones that differ.
- **Rooms**: groups of screens with one-tap presets such as "Lyrics on wall" and "IMAG".
- **System map**: every screen and the full chain feeding it: source, router, switcher, router again, screen. Select a screen to follow its picture from source to screen, or a source to see every screen it is on. It can also draw the whole system on one page, every device and how they are cabled, or every input and output of one device (see below).
- **Floor plan**: screens and equipment pinned on a plan of the building.
- **Full patch** (Engineer): every router output and what feeds it, plus naming problems worth a look. Select a column heading to sort by it.
- **Cabling** (Engineer, a trial): each router port and its whole run on one row: the panel line it leaves the rack through, its wall plate, what it ends at, and where. It shows and saves the same records as Ports and Patch panels, so it can be used beside them or left alone. Runs with something missing are marked, and **Save and go to the next one** moves down the list. The equipment on a run can be typed, or picked from the Devices page; a pick is saved on the device itself, so Devices and Cabling always say the same thing. Names typed on other runs are offered while typing. A plate or line with nothing plugged into it can be marked so, on the row or in the form; it is then complete and shown as Spare, the same Spare status the Ports page has.
- **Patch panels** (Engineer): a record of the jacks in a rack, where each one goes, and which router port it is patched to. Open jacks are shown, and a patched panel appears as a step in a signal path.
- **Ports** (Engineer): a register of every port on the router and the switchers: its wall plate, what is plugged in, a status, notes and the name it should carry. It checks every name against a standard, and exports to a spreadsheet and imports back.
- **Devices**: what is connected, where it is, and what each switcher mix is on.

### Information buttons

Sections that need explaining have a small round **i** button beside their heading or their one-line summary. Hovering over it, or tabbing to it, shows the explanation. Selecting it keeps the text open, which is how it works on a touch screen; select it again, select anywhere else, or press Escape to close it. On a phone the text appears along the bottom of the screen.

The pages show what is true right now and what you can do. How a section works, and why, is behind its **i**.

### Volunteer and Engineer

The app opens in **Volunteer** view, which is a separate, much simpler interface:

- One status line: everything looks right, some screens are different, or equipment is not answering.
- A list of spaces. Tap one to see its screens.
- Inside a space: large quick-setting buttons, then each screen with what it is showing. Tap a screen to choose a source from a short list.
- "Put it back" appears only when something in view has been changed.

Volunteer view has no menu, map, port numbers, filters or search. If a floor plan has been set up, it is offered as one extra tile.

**Engineer** view is everything described above: the menu, System map, Floor plan setup, Full patch and Devices. "Engineer view" at the bottom of the Volunteer page switches to it, and the Volunteer / Engineer switch in the top bar switches back.

### Engineer PIN

Engineer view can be protected with a PIN of 4 to 8 digits. Set, change or remove it on the **Settings** page.

- With a PIN set, "Engineer view" asks for it. Switching back to Volunteer locks it again.
- The server enforces it. Without the PIN, saving spaces, visibility, devices, Normal service or the floor plan is refused, and so is searching the network.
- Device addresses are only sent to an unlocked Engineer view.
- Five wrong tries in a row pause PIN entry for 30 seconds. Each further five doubles the pause, up to 15 minutes, until a right PIN is entered. The computer the app runs on is counted apart from the network, so wrong tries from other devices never stop the Engineer signing in there.
- An unlocked session lasts up to 12 hours or until the server restarts.

Only a salted hash of the PIN is stored, in `auth.json` next to the server. If the PIN is forgotten, delete that file and restart the server.

What the PIN does not do: it does not hide what screens are showing, which every viewer can see, and it does not encrypt anything. The app is served over plain HTTP, so on a shared network the PIN could be read in transit. Keep the server on a network you trust.

### Working in one space

The **Space** selector in the top bar narrows the app to one room:

| View | With a space chosen |
|---|---|
| Overview | Becomes that room's control page: its status, screens, presets and source list |
| System map | "Room screens" shows only that room's screens |
| Floor plan, Full patch, Devices | Unchanged; these are whole-building views |

The choice is remembered per browser, so a tablet left in a room stays on that room. It is a filter, not a lock: anyone can pick another space.

In the sandbox, the reset button on the Overview puts back only the chosen space. With "All spaces" it resets everything.

### System map views

The **Show** selector on the System map chooses what is drawn:

| Show | What it draws |
|---|---|
| Whole system: every device | One box per device and the cabling between them. See below |
| Room screens | Every screen and what feeds it: the outputs grouped on the Spaces page, then any other output that feeds a display, TV, LED wall, projector or monitor, under the place it is in |
| Every router output | All router outputs, traced through the switcher to their source |
| Router: inputs to outputs | The router by itself, each input joined to the outputs it feeds |
| Switcher: inputs to outputs | The switcher by itself |
| A room switcher: inputs to outputs | One entry per room listed in `venue.json` |

"Room screens" and "Every router output" draw the whole chain in five columns: Sources, Router, Switcher, Router, Screens. The first Router column is the crosspoint that feeds the switcher, such as "Router in 41 → out 11". The second is the router input each screen is switched to, such as "Router in 10". A route that never touches the switcher skips the middle columns.

These controls go with it:

- **Include unused inputs** adds inputs that feed nothing, drawn as dashed boxes.
- **Named only** hides ports that still have a default label such as `RTR-OUT-83`.
- **The filter box** narrows the map by name.
- **Devices** hides the Router or Switcher columns when you only care about one of them.
- **Paths** keeps only routes that go through the switcher, or only routes that stay in the router.

- **Column headings** sort the map. Select "Sources" to put screens that share a source next to each other, or "Screens" to put them in name order. Select the same heading again to reverse it, and a third time to go back to the usual order by room.

The map is for looking, not routing. Selecting a port shows what it feeds or what feeds it.

#### The whole system

"Whole system: every device" draws everything the app knows about on one page, with the router in the middle:

- **On the left** are the sources plugged into the router, and the devices that take a feed from it and send one back: the switcher, converters and recorders.
- **On the right** is everything the router feeds: each space with its screens, each room switcher, each monitor, and any other named outputs.
- **Lines** are cabling, labelled with router port numbers such as "Out 46, 47" and "In 33, 34". A grey line marked "not set" is a device whose cabling has not been entered yet.
- **Each box** shows what the device is doing now: what each mix is on, a recorder's state, a converter's formats, what each screen is showing. A dot shows whether the device is answering.
- NDI converters are drawn with a dashed edge and no line, because the app only knows that they are there.

Select a box to list its connections port by port. From there, "Show its inputs and outputs" opens that device's own view, and "Follow these screens" opens a space's screens.

### Following a signal path

Select a screen on the System map, or choose "Signal path" on any screen elsewhere in the app, to follow its picture:

- The map is replaced by that one path, drawn as a chain from source to screen with moving arrows showing the direction of flow. It has as many boxes as the path really has: three for a camera sent straight to a screen, six or more for a picture that goes through a mix and on to a room switcher.
- Each box is one device, such as the router, the switcher, a converter or a room switcher, with the port the picture comes in on and the port it leaves on. A path that ends at a recorder or a monitor ends with that device and its state.
- **Back to the whole map** returns to the overview. There, selecting any box, such as "Router in 2", shows every screen that passes through it.
- Above the chain, the card names what the screen is showing, with a button to open its room, and lists any keys on air on its mix.
- A room switcher's outputs are followed the same way: choose that switcher under **Show**, then select an output. If the room's building feed is set on the Devices page, the chain carries on through the main router to the real source.

The **On now / Plumbing** switch chooses what "the path" means:

| | On now | Plumbing |
|---|---|---|
| Follows | The picture, through whatever the switcher is cut to | Only the fixed routing |
| Starts at | The camera or computer on air | The switcher mix |
| Changes when | Someone cuts a camera | Someone changes a route |

## Download and install

Use the installer for your computer. It carries everything the app needs, so there is nothing else to install first.

Get it from the [Releases page](https://github.com/willcgage/venue-router/releases/latest):

| Computer | File |
|---|---|
| Windows 10 or 11 | `VenueRouter-<version>-windows-x64-setup.exe` |
| Mac with Apple silicon | `VenueRouter-<version>-mac-arm64.pkg` |
| Mac with an Intel processor | `VenueRouter-<version>-mac-x64.pkg` |

Pick a computer that stays on and that can reach your devices on the ports listed under [What you need](#1-what-you-need).

### Windows

1. Run the setup file. Windows asks for an administrator, because the installer adds a start-up task and a firewall rule.
2. Leave **Let phones, tablets and other computers on the network open it** ticked, unless this is a booth computer nobody else connects to.
3. When it finishes, it opens the app at http://localhost:8787.

**The installers are not signed yet**, so Windows may object. What to do depends on the message:

- **"Windows protected your PC"** (SmartScreen): choose **More info**, then **Run anyway**. If there is no such button, right-click the file, choose **Properties**, tick **Unblock**, and run it again.
- **Error 4551, or "An Application Control policy has blocked this file"**: the computer has Smart App Control on, or a policy from whoever manages it. These refuse every unsigned program and there is no way to allow just this one. Do not turn Smart App Control off for this: it cannot be turned back on without reinstalling Windows. Use [Install by hand](#install-by-hand) instead. That route runs the app with Node.js, which is signed, and ends up doing the same job.

To check that a download is the file that was built and tested, compare its SHA-256 with the one shown beside the file on the Releases page:

```powershell
(Get-FileHash .\VenueRouter-<version>-windows-x64-setup.exe).Hash
```

What it sets up:

- **The app** goes in `C:\Program Files\Venue Router`, with its own copy of Node.js.
- **Your setup** is kept apart in `C:\ProgramData\Venue Router`, so updating never touches it.
- **A "Venue Router" task** starts the app when Windows starts, before anyone signs in, and restarts it if it stops. It runs as the built-in Local Service account, which has no rights to the rest of the computer.
- **One firewall rule**, if you left the box ticked. It lets other devices reach this app only, on its port, on networks Windows treats as Private or Domain. If Windows treats your network as Public, other devices stay blocked until you change the network to Private or allow the port yourself.

To use another port, run the setup file from a terminal with `/PORT=9000`. To remove the app, use **Installed apps** in Windows Settings. Your setup is left in place.

**Moving from the install script.** If this computer already runs Venue Router from a downloaded folder with `install-windows.ps1`, just run the setup file. It stops the old copy, takes over its task, and copies your setup files from the old folder the first time. The old folder is left alone and can be deleted once you have checked the new one.

### Mac

1. Open the package. It is not signed yet, so macOS refuses the first time. Open **System Settings > Privacy & Security**, scroll to the message about the package, and choose **Open Anyway**. On macOS 14 and earlier you can instead right-click the package and choose **Open**.
2. Enter an administrator password when asked.
3. Open http://localhost:8787 on that Mac.

What it sets up:

- **The app** goes in `/Library/Application Support/Venue Router/app`, with its own copy of Node.js.
- **Your setup** is kept apart in `/Library/Application Support/Venue Router/data`. Reading it needs `sudo`.
- **A launch daemon** (`com.venuerouter`) starts the app when the Mac starts and restarts it if it stops. It runs as `nobody`, an account with no rights to the rest of the Mac.
- **Open to the network** on port 8787. To change that, edit `config.json` in the data folder and restart the Mac. If the macOS firewall is on, allow incoming connections for `node` when asked.

To remove it:

```bash
sudo "/Library/Application Support/Venue Router/app/uninstall.sh"
```

If this Mac already runs Venue Router from a downloaded folder, run `./install-mac.sh --uninstall` in that folder's `deploy` folder first, then copy your setup files into the data folder.

### First start

The first time, the app asks for the addresses of your main router and main switcher. Leave a box empty for one you do not have, or choose **Start without either**. It checks that each address you gave answers, and puts them the right way round if they were swapped. Either one can be added, replaced or removed later on the **Devices** page. This page only works on the computer the app is installed on.

Then carry on from [Set it up](#6-set-it-up).

### Updating an installed copy

The version a computer is running is shown at the bottom of the Engineer menu.

### The icon by the clock (Windows)

Venue Router runs in the background, with no window, whether or not anyone is signed in. On Windows the installer also adds a small icon in the notification area, by the clock, for whoever is signed in:

- It is blue while Venue Router is answering, and grey with an amber mark when it is not. An amber mark on a blue icon means a newer version is available.
- Double-click it, or choose **Open Venue Router**, to open the app in the browser.
- **Hide this icon** closes the icon only. Venue Router keeps running. The icon comes back at the next sign-in, or from "Venue Router icon" in the Start menu.

The icon is only a view of the app. The app itself is started by Windows as a background task under the Local Service account, so it does not depend on the icon, on anyone being signed in, or on any window staying open. The icon has no window of its own: nothing appears on the taskbar.

The icon is a PowerShell script that Windows already has everything for, so nothing extra is installed. On a computer where Windows is set to run only trusted scripts in full, it cannot draw an icon and leaves quietly; the app is not affected.

### Release notes

The **Release notes** page says what changed in each version, newest first, with the one that is running marked. Open it from the small print under the Engineer menu, or from the Updates card on the Settings page.

- When a newer version is available, its notes come first, marked "Not installed yet", so you can read what will change before installing.
- After an update, a banner in Engineer view says which version is now running, with **See what changed**. A browser that has never opened the app before is told nothing.

The notes for installed versions ship with the app, in `release-notes.json`. The notes for a newer version come with the daily update check, from that version's release on GitHub. Both are shown as plain text.

For anyone releasing a version: add an entry to `release-notes.json` first. The release step publishes that entry as the release's text, and stops if there is none.

### Updates

Once a day, and shortly after it starts, the app asks GitHub whether there is a newer release of this project. This is the only thing the app asks of anything outside your building. It is a plain read of a public page: nothing about your venue is sent. To stop it, untick **Check once a day for a newer version** under Spaces.

When there is a newer version:

- a banner across the very top of the window in Engineer view says so. **See what is new** opens the Release notes page, which shows what the new version will change before you install it. **Dismiss** puts the banner away for that version, in that browser. Volunteers are not shown it;
- the small print under the Engineer menu and the Updates card on the Settings page say so too, whether or not the banner was dismissed;
- on Windows the icon by the clock shows a notice, and its menu gains **Install version …**.

There are three ways to start the update from the icon: click the notice, choose **Check for updates** (which offers the install as soon as it finds a newer version), or choose **Install version …**. Each asks one question before anything is downloaded, with three answers:

- **Download and install** does the update now.
- **Not now** closes the question. The icon keeps its amber mark.
- **Skip this version** stops the icon mentioning that version: no amber mark and no notice until a later version comes out. The menu still offers it, marked "(skipped)", and **Check for updates** still finds it. This is remembered for the person signed in to Windows.

Installing downloads the Windows installer from this project's releases, compares its SHA-256 with the one GitHub publishes for that file, and starts it. Windows then asks for permission in the usual way. If the file does not match, it is deleted and nothing is installed. Your setup is kept, as with any update. Venue Router stops for about a minute while it updates, so do not do it during a service.

The app never installs anything by itself, and nothing is installed without someone at the computer agreeing to it. On a Mac, download the new installer from the release page and run it.

Download the newer installer and run it. Your setup is kept.

### Building the installers

The installers are built and tested by the **Installer packages** workflow in GitHub Actions. On every run it builds each one, installs it on a clean machine, checks that the app answers, installs it again over the top to check the setup survives, and uninstalls it. Pushing a version tag such as `v1.0.0` also attaches the three files to a release.

To build one yourself, on the kind of computer it is for:

```powershell
node deploy/build-package.js
```

The result goes in `dist`. The Windows build needs [Inno Setup 6](https://jrsoftware.org/isdl.php).

## Install by hand

These steps run the app straight from the source instead of from an installer. Use them to try a change, or on a system the installers do not cover. They take about ten minutes.

### 1. What you need

- **A computer that stays on**, running Windows 10 or 11 or macOS, on a network that can reach your devices.
- **[Node.js](https://nodejs.org/) 18 or later.** Install the LTS version, then open a new terminal window so it is picked up.
- **The addresses of your main router and main switcher**, if the building has them, such as `10.0.0.10` and `10.0.0.11`.
- **[Git](https://git-scm.com/)**, if you want to download with one command and update later. It is optional.

The computer must be able to reach these ports on your devices:

| Device | Port |
|---|---|
| Videohub router, ATEM switcher | TCP 9990 |
| ATEM switcher (mix, streaming and recording state) | UDP 9910 |
| HyperDeck recorder | TCP 9993 |
| Teranex converter | TCP 9800 |
| SmartView monitor | TCP 9992 |
| Streaming Encoder | HTTP, port 80 |
| Samsung display | HTTP, port 8001, and TCP 1515 while it is on |
| Magewell NDI converter | TCP 80 |

### 2. Download it

With Git:

```powershell
git clone https://github.com/willcgage/venue-router.git
```

Without Git: on the [repository page](https://github.com/willcgage/venue-router), choose **Code**, then **Download ZIP**, and unzip it somewhere permanent, such as `C:\VenueRouter` or your home folder.

### 3. Install the libraries

In a terminal, inside the folder you downloaded:

```powershell
npm install
```

### 4. Start it once

```powershell
node server.js <router-ip> <switcher-ip>
```

Then open http://localhost:8787 on that computer. You should see the Volunteer page, with "No spaces yet".

The two addresses are saved in `venue.json`, so you only type them this once. Typed addresses are only used when nothing is saved yet: after that the saved setup wins, and the main router and switcher are changed on the **Devices** page. If you leave them out, the app asks for them on a setup page instead, where either can be left empty. Stop the server with Ctrl+C before the next step.

If the page says it is still connecting, the computer cannot reach the router or the switcher. Check the addresses and the network.

### 5. Keep it running and open it to the network

Run the install script for your system, from the `deploy` folder.

**Windows**, in PowerShell:

```powershell
.\install-windows.ps1
```

If Windows says running scripts is disabled, run it this way instead, which allows this one script this one time:

```powershell
powershell -ExecutionPolicy Bypass -File .\install-windows.ps1
```

**Mac**, in Terminal:

```bash
./install-mac.sh
```

The script prints the addresses other devices can use. The options are described under [Keeping it running](#keeping-it-running).

### 6. Set it up

Do these on the computer that runs the app. Until a PIN is set, Engineer view only works there.

1. Open http://localhost:8787, choose **Engineer view**, go to **Settings**, and set a PIN.
2. Go to **Devices** and choose **Find devices** to add recorders, converters, monitors and room switchers.
3. Record the cables between the router and the switcher. In Engineer view, open **Devices**, choose **Edit** on the main router or the main switcher, and add each cable under **Router to switcher** and **Switcher back to router**. If they are wired in port order, **Fill the first ones in order** records them all at once. Without this, paths are not followed through the switcher.
4. Go to **Spaces** and add your rooms and the screens in each.
5. During a service, when everything is set correctly, choose **Save as Normal service** on the Overview.

### Updating

With Git, inside the folder:

```powershell
git pull
```

```powershell
npm install
```

Then run the install script again. Your setup files are not touched.

Without Git, download the ZIP again into a new folder and copy your setup files across from the old one.

### Your setup files

Everything about your venue is in these files. An installed copy keeps them in its data folder (`C:ProgramDataVenue Router` on Windows, `/Library/Application Support/Venue Router/data` on a Mac). A copy installed by hand keeps them inside its own folder. None of them are part of the download, so back them up, and copy them to move to another computer:

`venue.json`, `spaces.json`, `prefs.json`, `ports.json`, `panels.json`, `label-history.json`, `floor.json`, `floor-image.bin`, `normal-service.json`

`auth.json` holds the PIN. Leave it behind when moving and set the PIN again.

### Trying it without installing

Steps 1 to 4 are enough to look around. Run that way, the app is only reachable from that computer and stops when you close the terminal.

## Keeping it running

This is step 5 of [Install by hand](#install-by-hand) in more detail. A copy put in by an installer already does all of this. To run all the time on a computer at the venue, use the install script for that computer. Each one installs the libraries, opens the app to the network, sets it to start by itself and restart if it stops, and prints the addresses to open.

**Windows 10 or 11**, in PowerShell from the `deploy` folder:

```powershell
.\install-windows.ps1
```

That runs the app whenever you sign in, with no administrator rights. Two options need an administrator PowerShell:

- `-AtStartup` starts it when Windows starts, before anyone signs in. Use it on a computer nobody signs in to. It runs as the SYSTEM account.
- `-OpenFirewall` adds a Windows Firewall rule so other devices on Domain and Private networks can reach it.

**Mac**, in Terminal from the `deploy` folder:

```bash
./install-mac.sh
```

That runs the app whenever you log in, with no administrator password. If macOS asks whether to let `node` accept incoming connections, choose Allow.

Both scripts accept a local-only option (`-LocalOnly` or `--local-only`) for a booth computer nobody else connects to, a port option, and an uninstall option (`-Uninstall` or `--uninstall`) that leaves your setup files alone.

### After installing

1. On that computer, open http://localhost:8787, switch to Engineer view, go to Settings and set a PIN.
2. From a tablet or another computer, open the address the script printed.

Until a PIN is set, Engineer view only works on the computer running the app. Other devices can watch but cannot change the setup. That makes it safe to open the app to the network first and choose the PIN second.

### Things to know

- **Run one copy.** Spaces, the PIN, the floor plan and Normal service are files in this folder, so two computers running the app have two separate setups. Run a second copy only as a spare.
- **The log** is `logs/venue-router.log`. It records start-up, devices that stop or start answering, and PIN changes.
- **`config.json`** holds the listening address and port. The scripts write it, and it is not tracked by git.
- **No encryption.** The app is served over plain HTTP. Keep it on networks you trust.
- **Updating:** pull the new version into the folder, then run the install script again.

## Live and Sandbox

| Mode | What it shows | Changes |
|---|---|---|
| Live | The hardware, updated as it changes | For a signed-in Engineer: real, on the router, after confirming. For everyone else: refused, except in a space set for live changes |
| Sandbox | The hardware as it was when you opened the sandbox | Pretend, discarded when you return to Live. A quick setting saved here is kept |

## Set up your venue

Nothing about a venue lives in the code. Everything is in files next to the server that are not tracked by git, so each venue keeps its own and the repository holds none.

`venue.json` describes the building. The server creates it the first time the Devices page saves a change, and writes most of it for you. A few parts are still edited by hand. `venue.example.json` shows the shape:

```json
{
  "places": { "rtr": "Rack Room", "sw": "Rack Room" },
  "core": { "router": "10.0.0.10", "switcher": "10.0.0.11" },
  "ties": { "toSwitcher": [[0, 1], [1, 2]], "toRouter": [[0, 0]] },
  "common": [],
  "niceNames": { "out": {}, "src": {}, "mix": {} },
  "rooms": [{ "id": "room-chapel", "place": "Chapel", "ip": "10.0.0.50" }],
  "links": [{ "room": "room-chapel", "rtrOut": 15, "input": null }]
}
```

Written by the Devices page:

- `places`: where the router (`rtr`) and switcher (`sw`) are.
- `core`: the addresses of the main router and main switcher. Either is `null` when the building has none. Once this is saved, addresses given on the command line are not used.
- `rooms`, `decks`, `convs`, `mons`: room switchers, recorders, converters and monitors, with their cabling.

Edited by hand:

- `ties`: the cables between router and switcher, one entry each. It is filled in on the Devices page, so there is no need to edit it by hand. `toSwitcher` holds pairs of router output and switcher input; `toRouter` holds pairs of switcher output and router input. Router ports and switcher outputs count from 0, and a switcher input is its own number. The app assumes nothing about which ports are tied. A file from before version 1.24, with the two counts `routerToSwitcher` and `switcherToRouter`, is rewritten once as the list those counts stood for (the first ports, in order), and the file as it was is kept as `venue.before-rooms.json`. Without ties, paths are not traced through the switcher.
- `common`: the router inputs (counted from 0) offered first when choosing a source. Left empty, the first 16 named inputs are used.
- `niceNames`: optional friendlier names for router outputs (`out`, by number counted from 0), sources (`src`, by label) and switcher mixes (`mix`, by number). With any set, Engineer view gets a "Nice names" switch.
- `links`: which router output (counted from 0) feeds a room, and which input on that room's switcher it lands on. Use `null` if unknown. This can also be set on the Devices page, under each room switcher.
- `roomLinks`: a cable from one room switcher straight into another, as `{ "from": "room-a", "out": 1, "to": "room-b", "input": 2 }`: output `out` of switcher `from` goes to input `input` of switcher `to`, both counted as the switcher reports them, from 0. This can also be set on the Devices page, under the switcher that receives the cable.

Restart the server after editing `venue.json` by hand.

### Ports

The hardware knows a port's label and nothing else. The **Ports** page in the Engineer menu records the rest, and checks every name against a standard. Choose a device at the top (the router, the switcher or a room switcher), then Inputs or Outputs.

| Column | What it holds |
|---|---|
| Plate | Router only. What is printed on the wall plate, for ports that end at one. Empty for everything else. See below |
| Hardware label | What the device calls the port now. Read from the device, never changed |
| Should be | The name the port ought to carry, and whether the hardware label matches it |
| Location | Where the connected equipment is: a room, a position, a rack |
| Which output / Which input | For equipment with more than one: which of its outputs or inputs this cable is on |
| Connected | The equipment on the other end of the cable from this port: what feeds an input, or what an output feeds. Grey text is what the app already knows from ties and the Devices page |
| Status | Spare, Not working or Planned |
| Right now | What an output is showing, or how many outputs an input feeds |
| Notes | Anything else. Only engineers see notes |

Select **Edit** on a row to fill it in, and a column heading to sort. A switcher lists only its real inputs; the pictures it makes itself, from Color Bars on, are not ports.

#### Wall plates and the standard name

Some router ports end at a plate on a wall, and the rest go to equipment in the rack. The **Wall plates** card at the top of the Ports page holds two things for each direction:

- **How the plates are marked**, with `{n}` where the port number goes: `RTR-IN-{n}` for inputs and `RTR-OUT-{n}` for outputs.
- **Which ports have a plate**, as port numbers and ranges such as `66-96, 113-120`.

A port has a plate only when it is in the list. The app does not work out plates from the labels, so a marking with no ports listed means no port has a plate. Before version 1.24 the list was guessed from labels until one was saved; if yours was never saved, enter it once. To change it, choose **Change** and edit the ranges, or tick or untick "This port ends at a wall plate" when editing a single port. A port tied to the switcher, a recorder or a converter is never treated as a plate, even inside a range.

**A plate with its own marking.** Not every plate follows the pattern: one behind a display might say `MON1`. When editing a port that ends at a wall plate, the box **Plate is marked** holds what is printed on it. It is filled in with the usual marking, so it only needs changing for a plate that is different. That marking then takes the plate's place in the port's standard name. If the marking and the description say the same thing, as with a plate marked `MON1` on a port labelled `MON 1`, the name is just `MON1`.

**Making the plate labels.** "Make plate labels" on the Wall plates card opens every wall plate, with patch panel jacks below. "Only plates with their own marking" shortens it to the plates that do not follow the pattern. There are three ways to get the labels made:

| Choice | What you get | Use it when |
|---|---|---|
| Checklist | A list to print: what each label should say, where the plate is, what it is for and which router port it is wired to, with a box to tick | You type the labels into a label maker by hand, or want a list to walk the building with |
| Labels to cut out | The labels themselves, printed at the size you pick (small, medium or large), with dashed lines to cut along | There is no label maker. Print on sticker paper, or on plain paper to go behind a clear cover |
| File for a label maker | `venue-router-labels.csv`, one row per label, with the label text in the first column | Your label maker has software for a computer. Panduit Easy-Mark Plus, Brother P-touch Editor and Brady Workstation can each open a spreadsheet file and print one label per row, so nothing is typed twice |

Print with the Print button or the browser's own print command; the menus are left off the paper. For labels to cut out, set the print scale to 100%, not "fit to page", or the labels come out the wrong size. The app does not send anything to a label maker itself: a handheld label maker is driven by its own software, and the file is what that software reads.

A port whose label is only its plate name, such as `RTR-IN-66`, is a plate and not an unnamed port. Once "Connected" is filled in for it, that name is shown across the app in place of the plate name, "Named only" stops hiding it, and Full patch stops listing it under Worth a look.

Setting a plate pattern also switches on the naming standard for that direction. Every router port is named for **where its cable goes and what is on it**. What that name is depends on where the port's cable goes:

| The port's cable goes to | Standard name | Example |
|---|---|---|
| A wall plate on an input | The equipment, then the plate: the order the signal travels into the router | `Stage camera RTR-IN-14` |
| A wall plate on an output | The plate, then the equipment: the order the signal travels out of the router | `RTR-OUT-52 Side screen` |
| A wall plate with nothing plugged in | The plate name alone | `RTR-IN-14` |
| The switcher | The switcher port, then the switcher's own name for it | `SW IN 5 - Graphics`, `SW Out 2 - Program` |
| A recorder or converter | Left as it is, because its label names the device port | `REC-IN-01`, `TRNX-OUT-1A` |
| Anywhere else, such as other equipment in the rack | Just what it is for, with no plate name | `Multiview 1` |

The app knows which is which from the ties and the cabling recorded on the Devices page.

A plate is never renamed: its marking is what is on the wall. The equipment in the name is what is typed under Connected, or else the words already in the label, or else the monitor or encoder recorded on that output. Because the plate is always part of the name, one piece of equipment on several ports still gives each port its own name. A label written the other way round is turned round, not doubled.

**Equipment with more than one output or input.** "Which output" (on an input) or "Which input" (on an output) says which one this cable is on, such as `Fill` or `SDI 2`. It follows the equipment in the name: `Graphics computer Fill RTR-IN-12`. Leave it empty for equipment with only one. It is on the Ports and Cabling forms.
 A port marked Spare, or "Nothing plugged in" on the Cabling page, goes back to its plate name alone. Wherever the app shows a port's name to people, the plate is left off, whichever end it is on. Before any rename is sent to the router, the app saves the list of ports that have a plate, so a plate port given a short name stays a plate port.

For a port tied to the switcher, **the switcher's name is the master**. Rename an input on the switcher and the router port that feeds it is marked "Rename" with the new name ready. A switcher port still called "Input 12" or "Output 3" adds nothing, so its router port is just `SW IN 12`.

What a port is for comes from "Connected" if you filled it in, and otherwise from the current label with the port number and any status note taken off. For a port on a wall plate, here input 22, 31, 40 and 14:

| Hardware label | Standard name |
|---|---|
| `22: Podium` | `RTR-IN-22 Podium` |
| `Playback 2 (Not Working)` | `RTR-IN-31 Playback 2` (record "Not working" under Status) |
| `Input 040` | `RTR-IN-40` |
| `RTR-IN-14 Stage camera` | unchanged, it already matches |

The standard name is shown in grey under "Should be". To give one port a different name, enter it as "New label" when editing; that replaces the standard name for that port.

#### The naming check

- **Rename** marks a port whose hardware label is not the name under "Should be".
- **Name used twice** marks two ports on a device that would carry the same name.
- **Over 20 characters** marks a new label on a switcher that is longer than its input names allow.
- **Over 40 characters** marks a router name longer than a Videohub was found to take. It is not offered for renaming until it is shortened.
- "Only ports to check" keeps just those rows, and the chips above the table count them. Full patch shows the router's total under Worth a look.
- The switcher and room switchers have no plates, so they are checked only where a new label has been entered.
- With no plate pattern and no new labels, nothing is checked.

The check tells you what to change. Recording and checking change nothing on a device. Router names in this style still work with everything else in the app.

#### Renaming on the router

Router names can be typed into Videohub Setup, or sent from the Ports page. This is the only thing the app ever writes to a device.

1. Under **Rename on the router**, choose "Review renames". The card appears once wall plates are set up, since no names are proposed before then. The list shows every router port whose label differs from "Should be", with the label now and what it will become.
2. Untick any port to leave it alone.
3. Choose "Rename ports on the router" and confirm.

What keeps it safe:

- **Engineers only.** The server refuses a rename from anyone without an Engineer session, and refuses all renames until an Engineer PIN has been set. The Volunteer view has no way to ask.
- **Names only.** The app sends port labels and nothing else. It has no code that sends a route, a lock or any other setting.
- **Nothing is sent unseen.** Every rename is listed and confirmed first. If a label on the router changed after the list was made, that port is skipped and reported.
- **The router has the last word.** After sending, the app reads back what the router reports and lists any port it did not take.
- **Undo.** The last few renames are listed under "Recent renames", each with Undo, which puts those labels back. A port renamed again since then is left alone. The history is kept in `label-history.json`.

Names are limited to 60 plain letters, numbers and punctuation. New names appear on control panels and multiviewers straight away, so a service is not the time to rename.

#### Renaming on the switcher

The main switcher's inputs can be renamed the same way. Choose **Switcher** as the device on the Ports page.

1. Choose Edit on an input, enter a **New label** of up to 20 characters, and save. The switcher has no standard name to propose, so only inputs you have given a New label are ever renamed.
2. Under **Rename on the switcher**, choose "Review renames", untick anything to leave alone, then Rename and confirm.

What is different from the router:

- **Only the name is sent.** That is the input's long name. The four-character short name on the panel buttons is left as it is, and so is what each mix is cut to and every other setting.
- **Only real inputs.** Black, Color Bars, media players and the mixes are made by the switcher and are not offered. Switcher outputs cannot be renamed from the app.
- **Names over 20 characters are not offered,** because the switcher cannot hold them. They stay marked "Over 20 characters" in the list.
- The same safeguards apply: engineers only and a PIN must be set, every rename is reviewed and confirmed, a name that changed on the switcher since the list was made is skipped, the switcher's own report decides what counts as done, and each batch can be undone.

Because the switcher's name is the master for a tie, renaming a switcher input changes what the router port feeding it should be called. After a switcher rename, look at the router's list for the matching "Rename".

Room switchers cannot be renamed from the app. Their names are checked here and changed in ATEM Setup.

#### Spreadsheets

"Export as CSV" saves every port of every device as one file that opens in Excel or Google Sheets, with the proposed name and what needs doing on each row. Edit it there, save it as CSV again, and choose "Import a CSV":

- Rows are matched by the Device, Direction and Port columns, never by their order, so sorting or deleting rows in the spreadsheet is safe. Keep those three columns.
- Location, Connected, Status, Notes, New label and Plate are imported. A column left out of the file is left alone.
- Plate is what is printed on the wall plate. Change it for a plate that does not follow the pattern; put the usual marking back to clear that. An empty cell is left alone, and so is a Plate entered for a port that has no wall plate: whether a port has a plate is set on the page.
- The page shows every change the file would make and saves nothing until you choose Save.
- It warns about rows it could not match, a changed Hardware label (put the name you want in New label), and values that look like dates, which is what a spreadsheet does to a name such as `1-2`.
- Importing an older export puts back what that file held, so export a fresh copy before editing.

The register is saved in `ports.json`. An offline snapshot carries it too, without the notes.

### Names and places that fill themselves in

**An output named after what is on it.** A router output whose label is empty, or is exactly the plate marking set on the Ports page, such as `RTR-OUT-12`, says nothing about where it goes. When a monitor or a named screen is recorded as fed by it, the output is shown under that name everywhere: in its space, on the map and in a signal path. A monitor fed by two outputs, such as a scope with two screens, shows them as "SDI 1" and "SDI 2". What you enter under Connected on the Ports page still comes first, and a label that says anything else is shown as it is.

**Nothing is read from the wording of a label.** A label is unnamed only when it is empty. The app does not take `Output 12`, or any other wording, to mean a port is unused, and it does not work out what is plugged into a recorder, a converter, a monitor or an encoder from what a port is called. Labels differ from one building to the next. Cabling is what an Engineer recorded, and nothing else. The one thing taken off a label when it is shown is the plate marking, in the pattern you set on the Ports page.

**Spaces and locations.** A place has two parts: the space, which is the room, and the location inside it. "Main hall" is a space; "FOH" is a location in it. Wherever the app asks where something is (a port, a patch panel, a device, a run on the Cabling page), the space is picked from a list and the location is typed, with the locations already used there offered as you type.

The list is the list of spaces, on the **Spaces** page. Places in use that are in no space are named at the bottom of that page, each with **Make it a space**. For a place that fits no space, choose **Not in the list** and type it as before.

**Spaces on the floor plan.** In Engineer view, each space can be placed on the floor plan, the same way a screen is: choose Arrange, select it, and click the plan. Its pin stands for everything recorded there. Select it to see the screens, devices, patch panels and ports, grouped by location. The pin turns amber when a screen there differs from Normal service, and red when a device there is not answering.

Nothing that was recorded before is changed. A place is still kept as one line of text, the room and then the location, such as "Main hall FOH", and a place that begins with a room's name is shown as being in that room.

**Places.** Wherever a place is typed in full, the places already in use are offered as you type, so the same room is not spelled two ways. A place that differs from one in use only by capitals, spaces or punctuation is put into the spelling already in use. One that is a letter or two away from a place in use is pointed out, in case it is a slip.

**A new label with the wrong plate number.** On the Ports page, a New label that begins with another port's plate marking is flagged "Plate number is for port N", which catches a name copied from the row above.

### Patch panels

A patch panel is the row of jacks in a rack where the cables from wall plates meet the router. A short cable from a jack to a router port decides where that port really goes, and nothing in the system can see it. The **Patch panels** page in the Engineer menu is where it is written down.

To record one:

1. Under **Add a patch panel**, enter its name, where it is, and how many jacks it has.
2. Select a jack, either its square on the panel or its row, and fill it in:

| Field | What it holds |
|---|---|
| This position is | Usually "A line to somewhere in the building". The other choices are below |
| Label on the jack | What is printed on the panel, such as `MON1` |
| Goes to | Where the jack's fixed cable ends, such as "Wall plate behind the lobby TV" |
| Patched to | The router input or output it is patched to, or "Open, nothing plugged in" |

**Panels that have the router's ports on them.** On some panels the router's own inputs and outputs come out as jacks too, and a patch cable runs from one jack to another. For such a jack, set "This position is" to the router port it belongs to, and enter only its label. Then record the patch on the jack at the other end of the cable, the line, as usual. The line's row shows the router port and the jack the cable comes from, such as "Router out 12, through OUT-12", and the router jack's row shows which line is plugged into it. A router jack with nothing plugged in counts as open.

**A position with no jack.** Where a panel has a blank position, set "This position is" to "Empty, no jack fitted". It is not counted as open.

The panel is drawn as squares, solid for a patched jack and dashed for an open one, and the heading counts the open jacks. A router port's own jack is round, and a position with no jack is dotted. "Only open jacks" keeps just those rows. Two jacks recorded on the same router port cannot both be right, so both are marked to check.

What recording a patch does elsewhere:

- On the **Ports** page, the port's "Connected" column says which panel and jack it goes through, and where that jack leads.
- On the **System map**, a path that enters or leaves through a patched jack shows the panel as its own box, between the source and the router or between the router and the screen.
- In the map's **Whole system** view, each panel is a box beside the router: on the left for jacks patched to router inputs, on the right for jacks patched to outputs. A panel with both appears on both sides. Select it to list its patches.

#### Normal patching

A panel is usually meant to be patched one way and is changed now and then for an event. To have the app notice:

1. Record the panel as it is meant to be.
2. Choose **Save as normal**.

From then on, any jack patched differently is marked, whether it was moved, unplugged, or plugged in where nothing normally goes:

- its square on the panel gets an amber edge, and its row says what it normally is;
- the panel's heading counts them, or says "Patched as normal";
- Full patch lists the panel under Worth a look;
- in a signal path and on the Whole system view, the panel is marked and says "Not the normal patch".

When a panel is not as normal there are two choices. **Record as put back** sets the record back to normal, for when the cables in the rack have been moved back. **Make this the new normal** keeps today's patching as the normal from now on. Neither moves a cable; the app only keeps the record.

**Panel settings** renames a panel, changes its place or its number of jacks, or removes it. It also sets how the panel is drawn: "Jacks in a row" for a panel with more than one row, and "Jacks in a block" to leave a gap after every so many jacks, so the squares sit as the jacks do in the rack. A panel of two rows of 24 in blocks of four is 48 jacks, 24 in a row, 4 in a block. A panel cannot be made smaller than its last jack with something recorded on it.

#### Moving panels between computers, or filling one in from a spreadsheet

**Export CSV** on the Patch panels page saves `venue-router-panels.csv`: every jack of every panel, one row per jack. **Import CSV** reads such a file back and shows every change before anything is saved.

| Column | What it holds |
|---|---|
| Panel | The panel's name. A panel is matched by name; one that is not there yet is added |
| Where, Jacks in a row, Jacks in a block | The panel's settings. An empty cell leaves the setting alone |
| Jack | The jack's number, counting from 1 along each row in turn |
| Label, Goes to | As on the page |
| This position is | `Line`, `No jack`, or the router port a router jack belongs to, such as `Router out 12` |
| Patched to | A router port, such as `Router out 12` or `Router in 5`, or `Open`. An empty cell also means open |

Only Panel and Jack are required. A column left out of the file is left alone, and so are jacks and panels the file does not mention. A cell that cannot be read is reported and that jack keeps what it had. The saved normal is not in the file: after importing on another computer, choose **Save as normal** there.

This is a record kept by people. If a cable is moved in the rack and not here, the app shows the old patch. It is saved in `panels.json`, and an offline snapshot carries it.

### Following a picture along recorded cables

Every device has inputs and outputs, and a cable goes from one device's output to another device's input. Where those cables are recorded on the Devices page, a picture can be followed from where it ends back to where it starts, through any mix of router, switcher, room switcher, converter, recorder and NDI units. A main router is not needed.

On the System map, choose **Whole system: every device**. The **Follow a picture** card is at the top. Choose a screen, a monitor, a recorder or an encoder. In a space, **Signal path** on a screen that is on another device's output opens the same card. A screen on a router output opens the path described above.

- The path is drawn as a chain, one box for each device, with the input the picture comes in on and the output it leaves on.
- It follows each recorded cable, then asks the device at the other end what that output is carrying: a router or switcher by its routing, a converter by the input it is switched to, a decoder by the encoder it is showing.
- Nothing is guessed. The path stops, and says why in a sentence, where no cable is recorded, where a device is not answering, and where a device does not say what it is passing. A recorder says only whether it is recording or playing. Recording, the path carries on through its input. Playing, the path starts at the recorder. Stopped, the path ends there as "Not known".
- An input of a switcher with no cable recorded into it is shown as the source, by the switcher's name for it, with "No cable is recorded into it".

### Devices

The **Devices** page in the Engineer menu is where the app's routers and switchers are managed:

- **Find devices on the network** asks every address on a network who it is and lists the Blackmagic routers and switchers that answer. It reads each device's greeting and sends nothing else. Only private network ranges can be searched.
- **Add a device by address** adds one directly. The server checks that a router or switcher answers there first.
- The device list is a table: device, type, where it is, address, state and connections. Select a column heading to sort by it.
- **Edit** opens a device's settings under its row: where it is, how it is cabled to the router, and Remove. Removing a device only takes it out of the app.

#### Cables

**Edit** on any device shows it as a box with a socket for each input on the left and each output on the right. This is where cables are recorded, between any two devices, with or without a main router or switcher.

1. Select a socket. The page asks what is at the other end of its cable and lists the devices that have a socket to offer.
2. Select the device, then its socket. Each one says whether it is free or what is already plugged into it. A device with one free socket is not asked about.
3. The cable is recorded. The × on a socket takes its cable away.

- An output is one cable and goes to one place. If the output you choose already has a cable, the board says where it goes and offers **Move it here**. **Leave it where it is** changes nothing.
- An input is one cable. Recording a new one replaces the old one.
- A router or a switcher lists the sockets it reports. Other devices show each socket in use and one spare, up to eight.
- A router with many ports shows only the sockets in use, with a button to plug a cable into another.
- Recording a cable changes the app's record only. Nothing is sent to any device.

The older settings under the board (the router output a recorder records from, the cables between the router and the switcher, a room switcher's building feed, what a screen is plugged into) hold the same cables. A change in either place shows in the other.

#### How a cable is kept

A cable has one shape: `{ "from": { "dev": "rec-1", "out": 0 }, "to": { "dev": "rtr", "in": 6 } }`. `dev` is `rtr` for the main router, `sw` for the main switcher, or the id a device was given when it was added. Ports count from 0.

Setups made before this keep working and are not rewritten. The app reads their records as cables each time: the router ports set on a device, the cables between the router and the switcher, a room switcher's building feed, and what a screen is plugged into. A new cable is kept in one of those places when it fits one, so spaces, live changes and the Ports page see it. A cable that fits none of them, such as a switcher output into a converter, is kept in a `cables` list in `venue.json`. A cable goes when either of its devices is removed from the app.

#### Cabling

Blackmagic devices do not report what is plugged into them, so the app cannot read cabling from the hardware. What the system does hold is the names on the router's ports, and the app reads those:

- Nothing is filled in when a device is added, and nothing is suggested from the names on the router's ports. Record the cabling under Edit on the device's row.
- The Devices page shows each recorder's model, name, disk and state.

The app needs to know two things about each recorder's cabling: the router output it records from, and the router inputs it plays back on. A recorder is added with neither set. Record them on the Devices page. The app does not fill them in by itself, because labels differ from one building to the next.

### Converters

A Teranex added on the Devices page is watched over its own protocol (TCP 9800), listen only:

- A path that comes back from a converter carries on through it, to whatever is feeding the converter's selected input. The System map draws the converter in the middle column.
- A selected path says what the converter is doing, such as "1080p59.94 to 2160p59.94", and whether it has a signal on its input.
- A converter with no input signal, or with a test pattern switched on, is listed under "Worth a look" on the Full patch page.

This is the one place the app knows whether a picture is really present, because a Teranex reports it. Routers and switchers do not.

The app needs each converter's cabling: the router outputs that feed its inputs, in order with SDI 1 first, and the router inputs it returns on. A converter is added with neither set. Record them on the Devices page. A converter set to an input that is not cabled through the router, such as HDMI, ends the path there.

### Monitors

A SmartView added on the Devices page is watched over its own protocol (TCP 9992), listen only:

- The router output that feeds it is marked with the monitor's name, so a path ends at a real monitor and not only a router port.
- If the monitor is switched to a different input from the one that feed arrives on, the row says so. This catches "the router is right but the monitor is on the wrong input".
- The Devices page shows each monitor's model, name, selected input, brightness and tally border.
- A SmartScope says what each of its two screens is set to show, such as waveform, vectorscope or audio meters. The Devices page and the System map show this as Screen A and Screen B, the names the unit uses.
- A monitor that takes the connection and hangs up at once is shown as "Refusing the connection", not "Not answering". It is on the network and running, and will not talk to this app. Restart the monitor, or close other software connected to it. Blackmagic's protocol has no restart command, so this app cannot do it for you.

The app needs to know which router outputs feed each monitor, in order with SDI 1 first. Where one output is cabled to both inputs of a monitor, such as a scope showing two views of the same picture, add that output twice. A monitor is added with none set. Record them on the Devices page.

What the recorder says about itself is shown too:

- **Refusing the connection.** A HyperDeck takes a limited number of connections. One that is full turns this app away, and is shown as "Refusing the connection", not "Not answering".
- **The card.** "Card error", "Card cannot be recorded to" and "No card" are shown in place of "Not recording". The System map's detail also says whether the recorder is locked to reference.
- **A silent connection.** Every question gets an answer, so a recorder that has said nothing for more than two rounds of questions is connected to again.

### Changing the live router as an Engineer

In Live, an Engineer who has signed in can change what any router output shows. Nobody else can, apart from what a space set for live changes allows (below).

- **On a space's page:** select a screen, then a source, as in Sandbox.
- **On the Overview:** the card **Change any router output** lists every output and input, including outputs that are in no space.
- **Every change asks first**, and says what the output is showing now.
- **An output that feeds other equipment** (the switcher, a recorder, an encoder, a converter, a room's own switcher) is refused the first time, with a message naming what it feeds. Choosing **Change it anyway** sends it.
- **An output locked on the router** is left alone. The app never changes a lock.
- **Only the router is changed.** Switcher outputs cannot be changed from the app.
- Every change is written to the log with the output, the old input and the new one.

### Quick settings, Sandbox and Live

A quick setting is a saved set-up of one space's screens. Build it where it is safe and use it where it is real:

1. Switch to **Sandbox**. Nothing reaches the router.
2. Open the space and set its screens how you want them.
3. Under **Room settings**, name it and choose **Save as preset**. It is kept when you go back to Live.
4. In **Live**, an Engineer chooses the quick setting on the space. The page lists every output that would change, asks once, then sends them.

Only the router part of a quick setting is sent to the real system; a switcher part is left alone and the page says so. Locked outputs are skipped and reported. In a space set for live changes, volunteers (or its team) can apply a quick setting too, but only when every change in it is one they could make by hand: that space's own screens, to that space's own sources.

### Changing a screen on the live system

By default the live system can only be watched, and changes are practised in Sandbox. An Engineer can lift that for one space at a time, on the Spaces page, with "Volunteers can change these screens on the live system". Then a volunteer who opens that space can tap a screen and choose a source, and the router is told to make that one change.

What is allowed is narrow, and the server checks every part of it again, whatever the page offered:

- Only the screens in that space, and only the sources the Engineer ticked for it.
- Never a router output that feeds the switcher, a recorder, an encoder, a converter or a room's own switcher.
- Never an output that is locked on the router.
- Only the router. Anything on the switcher stays practice-only. A quick setting can be applied only when every change in it is one of the above.

**Teams.** A team is a name, a PIN of 4 to 8 digits, and the spaces that PIN opens, set up on the **Teams** page. Give a team's PIN to the people who run those rooms. A device where it has been entered shows only that team's spaces, including ones hidden from other volunteers, and stays that way until someone chooses "Leave this team". The device keeps a token from the server, not the PIN.

A space that belongs to a team can be changed only by that team or by a signed-in Engineer. A space that belongs to no team can be changed by anyone who can open the page on the network, and the Spaces page says so. Only a salted hash of each PIN is kept, in `teams.json`. Each team needs its own PIN, different from the Engineer PIN, and five wrong tries pause team PIN entry for 30 seconds.

**Locking a device that is left alone.** A device that used a PIN and then sits unused locks itself, and the PIN has to be entered again. Engineer view locks after 15 minutes without use and a team device after 30; an Engineer can change both on the Settings page, from 5 minutes to 4 hours. The server keeps the time for each device, so closing the page or leaving it open does not get round it, and a locked Engineer page is sent only what any visitor is sent. An Engineer sign-in also ends after twelve hours whatever happens.

A tablet that lives in a room can be made a fixed device: on that device, choose "Keep this device unlocked" and enter the Engineer PIN. It then stays set to its team and does not lock, including across a restart of the server. The Spaces page shows how many fixed devices each team has, and "Lock every device set to this team" makes all of them enter the PIN again. Changing a team's PIN does the same.

Every change is written to the log with the space, the output and the inputs it moved between.

### Restarting a recorder

The HyperDeck protocol has a `reboot` command, and it is the one thing this app can send that changes a recorder. It is on the Devices page, under Edit for a recorder, as "Restart this recorder".

- Only an engineer who has entered the PIN can use it. With no PIN set it is refused.
- It always asks first. The recorder is off for about a minute and cannot record or play until it is back.
- If the recorder is recording, the question says so and the button reads "Stop the recording and restart". The server checks again when the request arrives, and refuses a restart of a recording recorder that was not confirmed in those words.
- A recorder that is not answering cannot be restarted from here.
- Each restart is written to the app's log.

### Screens

A screen is anything a person looks at: a display, a TV, an LED wall, a projector or a monitor. The screen is where a path ends, and the device is the thing that has that screen. On the System map each screen is one box, with the device and its state on the line under it, as in "Lobby left, in standby".

"Room screens" lists a screen as soon as it is tied to a router output on the Devices page. A screen is in the space where it is recorded as being; one whose place is in no space is listed under that place. A router output with nothing recorded on it is not a screen. It is drawn as cabling, with "Nothing recorded as plugged in".

A screen that is not on the network, such as an LED wall behind a processor or a projector, is added on the Devices page under "Or add a screen that is not on the network": its kind, a name and where it is. The app asks it nothing and shows it as "Not watched", never as not answering. Its kind can be changed under Edit.

### Displays

A Samsung commercial display added on the Devices page is asked one thing every fifteen seconds: its own description, which any device on its network can read without a sign-in. From that the app takes the name the display was given, its model, and whether it is on or in standby. Nothing else in the answer is kept.

A display does not say what is plugged into it, so that is recorded once on the Devices page: a decoder on the network, or a router output. A path then ends at the screen, as in "Lobby left, in standby", which explains a dark screen at a glance. A display that was never named reports only its family name; type a name on the Devices page, which is kept in this app and not sent to the display.

While a display is on, it is also asked three questions on its control port (Samsung's MDC, TCP 1515), once a minute: which input it is showing, its software version and its serial number. A display in standby refuses those, so it is not asked; the software version last read is kept, with the day it was read. The Devices page then reads "On, HDMI 3", and "Worth a look" says when displays of one model are on different software. The serial number is shown only to a signed-in engineer.

Those three questions are all the app can send. Each is a command code with no data, which is how the protocol words a question; a command that changes a display carries data, and the server has no code that builds one. So the app cannot turn a screen on or off, change its input or its settings, or update it. A display updates its own software, from its Support menu.

The control port answers only if "Remote Management" is allowed in the display's Security menu and "Secured Protocol" is off. With Secured Protocol on, the display still shows as on or in standby, but its input and software version stay blank. If the display is set to show a message when it is controlled this way ("MDC Message" in its menu), turn that off to keep the screen clear.

### Streaming encoders

A Blackmagic Streaming Encoder HD or 4K added on the Devices page is asked two things over its REST API, every five seconds: what it is, and the state of its stream. The page shows "Streaming" with the bitrate and how long it has run, "Connecting to the stream", "Stream interrupted" or "Not streaming". An interrupted stream is listed under "Worth a look".

The same API can hand out the stream key and the sign-in for the streaming service. This app never asks for them. As a second guard, only the named fields (state, bitrate, format, duration, product and device name) are copied out of an answer, so nothing else an encoder sends can reach a browser or a file. Nothing is sent that changes the encoder: the stream is not started or stopped from here.

A HyperDeck reports nothing unless asked, so for recorders the server sends status questions and a request to be told about changes. It never sends record, play or stop.

Record, play, stop and a change of clip or format show up at once. Time and space left are asked for every 20 seconds, and the screens are updated when the time left moves into a different minute. This is deliberate: while recording, a HyperDeck would otherwise report its time left every second, and every screen would redraw every second with it. It suits an overview; it is not a second-by-second counter.

The app traces paths through one main router and one main switcher. Spaces, presets and Normal service refer to the main router's port numbers, so replacing it usually means setting those up again.

### A building without a main router or switcher

The main router and the main switcher are each optional. The app works with both, with only a router, with only a switcher, or with neither.

- **With neither**, it is a record: devices, screens, spaces, patch panels and the floor plan. It still watches the other devices, such as recorders, monitors, NDI units, displays and encoders.
- **A screen can be on an output of any device.** On the Devices page, **Edit** on a screen and choose what is plugged into it: a router output, a main switcher output, a room switcher output, a recorder, a converter or an NDI decoder. A screen is a screen in its space whichever it is. On a switcher output, the space shows what that output is carrying.
- **Without a router**, a picture is followed along the cables recorded on the Devices page, device to device, and the whole-system map draws those cables as lines, each with the output it leaves and the input it arrives on. Normal service and live changes are about router outputs, so they are not offered. Full patch and Cabling say so in one sentence. A device's **Edit** panel has no router port to choose, and still has its sockets.
- **Without a switcher**, a path stops at the router. There are no cables between the two to record, and the Ports page lists only the router and any room switchers.
- The status dots at the top show only the equipment there is.

**To add one**, open **Devices** in Engineer view. A card at the top says which is missing. Enter its network address there and choose **Add a main router** or **Add a main switcher**. The app reads the device's greeting to check the address and sends nothing to it.

**To remove one**, choose **Edit** on its row, then **Remove from the app**. You are asked to confirm, and told what goes with it:

| Removing | Also clears | Keeps |
|---|---|---|
| The main router | The cables between it and the switcher, the router outputs and inputs set on each device, building feeds to room switchers, router port records and wall plate markings, the router ports on patch panel jacks, each space's sources and live changes, quick settings on the router, and Normal service | Every device and screen, the spaces, the patch panels and their jacks, the floor plan, the switcher and its records |
| The main switcher | The cables between it and the router, its port records, quick settings on the switcher, and the switcher's half of Normal service | Everything else |

Before anything is cleared, the files as they are are copied into a folder beside them, named `backup-` with the date and time and `before-removing-main-router` or `before-removing-main-switcher`. Nothing is sent to the device: the app only stops listening to it.

### NDI converters

Without a sign-in, a Magewell Pro Convert added on the Devices page is shown with its status only:

- Whether it is answering, checked every ten seconds. If one stops, it is listed under Check these.
- On units with newer firmware, the picture it reports, such as 1080p60. Older units do not say, and show "picture not reported".
- A name and a place that you give it. The unit does not give its own name without a sign-in.

Those are the two questions a unit answers for anyone on the network. Everything else needs a sign-in.

#### Signing in to the Magewell units

Under **Magewell sign-in** on the Devices page, enter the user name and password the units use, and choose Save sign-in. One sign-in is used for every unit. Signed in, each unit also gives:

- whether it is an encoder or a decoder, its model and its firmware;
- the name the unit was given, and its NDI name;
- for a decoder, the source it is showing.

An encoder's router output is recorded: open the encoder on the Devices page and set **Fed by router output**. The app does not match an encoder to a router label. With that set, a decoder can be followed back: the decoder says which source it is showing, the source is matched to an encoder, and the encoder's router output says what the picture is. Where a decoder shows one of its own saved presets, the app looks up where that preset points and matches that. A match is made on the encoder's NDI name, the name it was given, or its network address. A decoder showing something that is not one of your encoders, such as a presentation computer, is shown with the source's name and goes no further.

**An encoder is a pass-through, not a screen.** The router output that feeds an encoder is carried over the network to every decoder showing it, and those decoders are the displays. So:

- The Overview has a **Decoders on the network** list: each decoder, where it is, the picture on it, and the encoder and router output it comes by way of. Volunteers see the same displays under "Screens on the network".
- Where a space lists an encoder's router output, it is marked "NDI encoder" and the displays showing it are listed beneath.
- A signal path for that output does not stop at the encoder. It carries on to the display, or says how many displays are showing it.
- On the **System map**, the encoder's router output is replaced by one row for each display showing it, so a line runs from the source to the screen on the wall. An encoder that no display is showing keeps its row, marked "encoder, no decoder".
- In the map's **Whole system** view, each encoder is a box fed by the router, and the displays showing it are drawn one step further right, joined to it by a line. That line is the network, not a cable. Displays showing something that is not one of your encoders are grouped under "Other sources".
- On the Ports page the output's "Connected" column names the encoder and how many displays show it.

Changing the router output that feeds an encoder changes every decoder that shows it.

What the app does with the sign-in:

- **It only reads.** It signs in and asks for a unit's summary and, on a decoder, its selected source and its list of saved presets. It never selects a source or changes a setting.
- **The password stays on the computer that runs the app.** It is kept in `magewell-auth.json` in the data folder, as the user name and the MD5 of the password, which is the form the unit itself asks for. It is not in the feed, is never sent to a browser, is not written to the log and cannot be read back on the page. To change it, enter it again. Treat that file like a password: anyone who can read it can sign in to the units.
- **A refused sign-in is not repeated.** If a unit refuses the name or password, the app says so under Worth a look and does not try that unit again until the sign-in is changed, so a wrong password cannot lock a unit out.
- **Remove sign-in** deletes the file, and the units go back to status only.

With an Engineer PIN set, saving or removing the sign-in needs it.

NDI devices are usually on their own network. To find them, enter that network's first three numbers under **Find devices on the network**. The computer running the app has to be able to reach that network.

### Spaces

A space is a room. It holds what is recorded as being there: screens, other equipment, wall plates and patch panels. An engineer sets spaces up in the app, under **Spaces** in the Engineer menu:

- Rename a space, reorder spaces, add a new one or delete one. Renaming a space renames the room, so every place recorded in it follows.
- See what is in each space: its screens and where pictures end up, the equipment there, the cabling that ends there with nothing recorded on it, and its patch panels.
- Delete a quick setting, and choose whether a space asks before changing.
- Choose what volunteers can see: each space has a "Volunteers can see this space" box, and a section at the bottom covers rooms with their own switcher, the floor plan, and the router and switcher pins on it. Engineers always see everything.

**One output, one place.** A router output is one cable, so it is recorded as going to one thing: the switcher, a recorder, an encoder, a converter, a monitor or a screen. Recording a second device on an output that already goes somewhere is refused, with **Move the cable here** to take it off the other device. If a saved setup already has two devices on one output, the Devices page lists it at the top, and that output is in no space and cannot be changed by volunteers until one of the two is taken off. A distribution amplifier, which is how one output really reaches two places, is not a device the app knows yet.

**A screen is in a space because of where it is.** Nothing is added to a space by hand. On the Devices page, open a screen (or add one), choose its space under **Where it is**, and choose the router output that feeds it. It then appears in that space for volunteers. A recorder or an encoder shows in its space the same way, to watch only. A router output with nothing recorded on it is only cabling and is in no space.

**Moving from an older version.** Before version 1.24 a space was a list of router outputs picked by hand, and rooms were a second list. The first time a newer version starts, it moves that setup once:

- Each output that was in a space, and has nothing recorded on it, becomes a screen recorded in that space, of the kind "Other screen", with no name. It is shown, but volunteers cannot change it on the live system until an Engineer has named it on the Devices page: an output that was only in a list may not be a screen at all. If it is really something else, record that device on the output and the unnamed screen is removed.
- An output that already has a device recorded on it shows in the space where that device is. A recorder in the rack shows under the rack's space, not under a space it was listed in before.
- Every room becomes a space, hidden from volunteers until you show it.
- Quick settings, Normal service, teams and the order of screens are kept.

The files as they were are kept beside the new ones as `spaces.before-rooms.json`, `venue.before-rooms.json` and `prefs.before-rooms.json`. The log says how many of each there were.

Changes are saved on the server in `spaces.json` (and `prefs.json` for the visibility choices) as they are made, and every open copy of the app picks them up, including the Volunteer view. Quick settings saved from a space's page are stored there too, so they survive a reload.

A new install has no spaces. Volunteers see "No spaces yet" until an engineer adds the first one.

### Backups

On the **Settings** page, **Backups** is where an Engineer copies everything the app has recorded, and puts a copy back.

- **Back up now** makes a backup straight away.
- **The list** shows each backup: when it was made, why (by hand, scheduled, before a reset, before a main router or switcher was removed, before a backup was put back) and what it holds.
- **Put back** replaces the setup as it is now with what a backup holds. The setup as it is now is backed up first, so putting one back can itself be undone. You type RESTORE to confirm, and the app starts itself again. The Engineer PIN in use now stays; the backup's own PIN comes back only when no PIN is set now. Team PINs come from the backup.
- **Delete** removes one backup, after asking.
- **Backing up on a schedule**: never, every day, or every week on a day, at a time you set. The app makes the backup itself, by the clock of the computer it runs on, so no scheduled task is needed. If the app was not running at that time it makes the backup when it next starts. When nothing has changed since the last backup, that one is skipped.
- **Scheduled backups to keep** is a rolling number, 14 unless changed. When a new scheduled backup takes the count past it, the oldest scheduled ones are removed. Backups made by hand, before a reset, before a removal, or before a backup was put back are never removed this way.

A backup is a folder named `backup-<date>-<time>-<why>` beside the app's other files. It holds the PINs in scrambled form and any stored device sign-ins, so treat the data folder as private. To keep a copy somewhere else, copy those folders; a folder copied back beside the others shows in the list again. The schedule is kept in `backup-plan.json`, which is not part of a backup. Nothing here is sent to any device.

### Starting over

At the bottom of the **Settings** page, **Start over** clears what the app has recorded so a setup can be built again from nothing. It is for an Engineer, and there are three levels:

| Level | Clears | Keeps |
|---|---|---|
| Spaces and teams | Spaces, teams, quick settings, Normal service, floor plan pins | Devices, ties, cabling, ports, patch panels |
| Everything recorded | All of that, and every device except a main router and main switcher, the ties, cabling, port records, plate lists, patch panels, the floor plan, stored Magewell sign-ins and the label history | A main router or switcher that is in the app, the Engineer PIN, update and lock settings |
| Factory reset | Everything, including any main router and switcher and the Engineer PIN | Nothing. The app opens at first-time setup, on the computer it runs on |

Choose a level and the page lists what will be cleared, with counts. Type RESET and choose **Clear and start again**. The app then starts itself again, which takes a few seconds.

- **A copy is made first, every time.** Every data file is copied into a folder named `backup-<date>-<time>-before-reset` beside the app's other files, and checked, before anything is cleared. To undo a reset, choose **Put back** on that backup under **Backups**.
- **Nothing is sent to any device.** A reset only forgets what was recorded here. Router labels, routes and locks are not touched.
- Addresses typed on the command line when the app is started are only used when nothing is set up yet. After a factory reset that is the case again, so a start with typed addresses sets the app up with them.

A single device is removed on the **Devices** page: **Edit** on its row, then **Remove from the app**. The main router and the main switcher are removed the same way, and a backup is made first.

## Normal service and the floor plan

- **Normal service**: in Live mode as an Engineer, choose "Save as Normal service" on the Overview when everything is set correctly. It records routes only, not which camera is on each mix.
- **Floor plan**: as an Engineer, open Floor plan, choose Arrange, add a plan image (PNG, JPEG or WebP up to 8 MB), then place each screen.

Both are saved as local files next to the server (`normal-service.json`, `floor.json`, `floor-image.bin`). Like `spaces.json`, they are not tracked by git, so back them up separately.

## Offline snapshot

`capture.js` reads the devices once and writes `venue-snapshot.html`, a copy of the app with that snapshot inside it. It can be opened or shared without the server:

```powershell
node capture.js
```

It reads the main router and main switcher saved in `venue.json`. A building with only one of them, or with neither, still gets a snapshot of what is recorded. If nothing is set up yet, give the addresses after the command: `node capture.js <router-ip> <switcher-ip>`. Opened this way the page behaves like a sandbox on that snapshot.

Recorders, converters, monitors and NDI converters are in the snapshot too: where each one is and which router ports it is on, so the whole-system map is complete. They are not asked for anything when the snapshot is taken, so it has no status for them, and it holds no device addresses.

`venue-snapshot.html` contains your device labels and spaces. It is not tracked by git, and `venue-router.html` itself never holds any venue data: the server puts the current state into the page at the moment it serves it.

## Tests

```
npm test
```

The tests need no hardware and take a few seconds. They run on every pull request, on Windows, Mac and Linux.

- **The server** is started for real against pretend devices on the same computer (`test/pretend-hub.js` speaks the Videohub protocol). There is no pretend ATEM, so the server is handed a stand-in for the switcher library (`test/stand-in-atem.js`) that records every call made on it. The tests check what it reads, what it saves, who is refused, and exactly what it sends when an engineer renames ports: label blocks only to the router, an input's name only to the switcher, never a route or any other setting.
- **Cables** (`test/cables.test.js`): older records read as cables, recording and removing a cable on the server, and following a picture along cables that do not pass through a router.
- **The page's logic** is loaded outside a browser on a small made-up venue (`test/fixture.js`): following a picture back to its source, the naming standard, cabling read from labels, the whole-system view, sorting, and the spreadsheet round trip.

A device address in `venue.json` may carry a port, as in `127.0.0.1:19990`. That exists so the tests can reach their pretend devices; real devices use the standard port and need none.

## Files

| File | Purpose |
|---|---|
| `test/` | The tests, a pretend Videohub and a made-up venue. Not part of an installed copy |
| `server.js` | Watches the devices and serves the live page |
| `venue-router.html` | The whole interface, in one file |
| `capture.js` | Writes an offline copy of the app with a snapshot inside it |
| `atem-read.js` | Reads the ATEM's mix state once, used by `capture.js` |
| `venue.example.json` | The shape of `venue.json`, with made-up addresses |
| `data-dir.js` | Says where the setup files are kept |
| `device-kinds.js` | What the app knows about each kind of device, and the one shape a cable is read in. Used by the server and by the page |
| `deploy/` | Install scripts for Windows and Mac, and what builds the installers |
| `.github/workflows/package.yml` | Builds and tests the installers |

Created on each computer and not tracked: `venue.json`, `spaces.json`, `prefs.json`, `ports.json`, `panels.json`, `auth.json`, `floor.json`, `floor-image.bin`, `normal-service.json`, `config.json`, `logs/`, `venue-snapshot.html`.

## How it reads the hardware

- **Routes, labels and locks** come from the Videohub Ethernet Protocol on TCP 9990. The ATEM Constellation and ATEM Mini Pro answer this protocol too, which exposes their output routing. The connection is checked with the protocol's `PING` every ten seconds. Once a device has answered one, a `PING` that brings nothing back in five seconds means the connection has died without closing, for instance after the network dropped, so it is closed and made again. A device that has never answered a `PING` is left alone. A lock set from the computer this app runs on is shown as "Locked from here"; the router reports the difference. On a router with a Take button, an output that waits for it is marked "Waits for Take". A device that answers but reports no router attached, or that its software needs updating, is said so on the Devices page.
- **Streaming and recording state** of a room switcher comes from the same ATEM protocol, on a listen-only connection.
- **Recorder state** comes from the HyperDeck Ethernet Protocol on TCP 9993, using status queries and change notifications only.
- **Renaming** uses the same Videohub connection as reading: the app sends an `INPUT LABELS` or `OUTPUT LABELS` block, waits for the router to acknowledge it, and then relies on the router's own report of its labels.
- **Converter state** comes from the Teranex Ethernet Protocol on TCP 9800, listen only.
- **Monitor state** comes from the SmartView Ethernet Protocol on TCP 9992, listen only.
- **Display state** comes from the description a Samsung display gives at port 8001, one read-only request, and from three read-only MDC questions on TCP 1515 while it is on.
- **Streaming encoder state** comes from the Streaming Encoder Control REST API, two read-only questions.
- **Mix state** (what is on each M/E, and which keys are on air) comes from the ATEM's own protocol through the [atem-connection](https://www.npmjs.com/package/atem-connection) library.

### Adding a device from another maker

Everything the app needs to know about one kind of device is in `device-kinds.js`: its name, its inputs, its outputs, what an output is carrying, and whether it is answering. The cables, the path, the map and the Devices page work from that and nothing else. A device from another maker needs a kind there, and in `server.js` the code that listens to it, listed in `WATCH`. Only Blackmagic and Magewell devices and screens have a kind today.

## Known limits

- With a main router, the whole-system map is drawn round the router. A cable that does not go through the router is a solid line with its output and input on it. Between the two sides of the map it runs under the router, so a map with many such cables grows tall.
- The path card follows what each device says at that moment. It does not show Normal service, and a screen is not changed from it.
- A device that lists no ports of its own, such as a converter or a monitor, has numbered sockets ("SDI 1", "Output 2"), not the names printed on its back.

- Without a Magewell sign-in, NDI is status only: the app shows that a Magewell converter is there, not what it is sending or showing. With one, a decoder is followed to the encoder it is showing, by the encoder's NDI name. Other NDI sources, such as a presentation computer, are not shown at all.
- It cannot tell whether a picture is actually present, only how things are routed. The exception is the input of a Teranex converter.
- Clean feeds are not traced back to a mix.
- Downstream keys are listed as on air but not tied to a particular mix.
- Until a PIN is set, anyone at the computer running the app can use Engineer view. There are no individual accounts, so the PIN is shared.
- One floor plan only.
- Plumbing stops at a switcher mix; it does not draw the inputs available to that mix.
- The whole-map overview still has fixed columns, so it shows a room switcher only in its own view. The full chain appears once a screen or output is selected.
- A feed from one room switcher into another is followed by **Follow a picture**, and not in a room switcher's own view.
- It has not been observed reacting to a route change made on the hardware during a service.

## Licence

Venue Router is released under the [MIT licence](LICENSE). You are free to use it, change it and share it. It comes with no warranty.

The installers include a copy of Node.js, which has its own licence (`NODE-LICENSE.txt` in the installed folder). Blackmagic Design, ATEM, Videohub, HyperDeck, Teranex and SmartView are trademarks of Blackmagic Design. This project is not affiliated with or endorsed by them.
