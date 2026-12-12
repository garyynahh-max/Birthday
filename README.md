# Across the Miles — LDR Birthday Experience

A two-person birthday celebration website with:
- Private room codes and shareable invitation links
- Browser-to-browser video calling (WebRTC)
- Synchronized cake candle and cake-cutting moments
- Confetti, rose petals, fireworks and reactions
- Editable birthday letter (saved locally in the browser)
- User-supplied music (the audio file stays on each device)
- Responsive layout for phones and laptops

## Run on Windows

1. Install **Node.js 20 or newer** from https://nodejs.org/
2. Extract this ZIP.
3. Open the extracted folder in VS Code or PowerShell.
4. Run:

   ```powershell
   npm install
   Copy-Item .env.example .env
   npm start
   ```

5. Open http://localhost:3000

## Test the experience

- Open the site in two separate browsers/devices.
- On device 1, enter your name, her name, and generate a room code.
- On device 2, enter the same room code and your own display name.
- Allow camera and microphone access.
- Try reactions, blow candles and cut the cake. Celebration events sync to both screens.

**Important:** `localhost` is suitable for testing on the same computer. For another device on the same Wi-Fi, use your computer's local IP address and ensure the firewall allows the Node server. Browsers generally require HTTPS for camera/microphone access on public networks.

## Deploy online

Deploy this Node app to a host that supports persistent Node.js web services and WebSockets (for example, Render, Railway, or a VPS). Set the start command to `npm start`. The host must provide HTTPS and support Socket.IO/WebSocket connections. Do not deploy as a static-only website.

After deployment:
1. Open the HTTPS URL.
2. Generate a room code.
3. Copy the room link and send it to her.
4. Both of you open the link and allow camera/microphone permissions.

## Video-call reliability / TURN

The app uses public STUN servers by default. This works on many networks, but some mobile carriers, office networks, VPNs and strict NAT/firewall setups require a TURN relay. For best reliability, obtain TURN credentials from a reputable provider and set these environment variables on the host:

- `TURN_URL` — one or more TURN URLs, comma-separated (for example `turn:host:3478?transport=udp,turns:host:5349`)
- `TURN_USERNAME`
- `TURN_CREDENTIAL`

Restart the service after setting them. TURN relays media and may incur provider charges. Use a provider with clear privacy and retention terms.

## Privacy and limitations

- Room codes are unguessable-ish invitation identifiers, not authentication. Treat the invite URL as private and don't post it publicly.
- The server relays call signalling and celebration events; video/audio streams are peer-to-peer when possible, or relayed by TURN if configured. This app does not record calls.
- Use a long random room code for privacy. The two-person room limit is enforced by the server.
- The birthday letter is local to each browser; it is not shared/synchronised. Personalise it on your device before the call, or share the text with each other.
- Music is selected separately on each device because browsers do not allow one device to control another device's local audio files.
- The optional microphone candle detector is enabled by **pressing and holding** “Blow the candles” for about 0.65 seconds. A normal tap blows the candles manually.
- For a production launch, add stronger room authentication/rate limiting, HTTPS hosting, TURN service, and test on the actual phones and networks you will use.

## Project structure

```text
ldr-birthday-experience/
├── public/
│   ├── index.html
│   ├── style.css
│   └── app.js
├── .env.example
├── package.json
├── server.js
└── README.md
```


## Personalised edition
This build is styled as a dreamy midnight birthday surprise for **Guriiiii**, from **Guriiiiii**, with moonlight, starfield and rose accents. The welcome form is prefilled with these names; either person can edit the fields before entering the room. The birthday letter is an editable starting draft.
