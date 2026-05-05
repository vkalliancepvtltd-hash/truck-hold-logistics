# Truck Hold Logistics

A deployable logistics hold-management app for truck image uploads and hold reasons. Operators can upload a truck photo, enter or edit why the truck is on hold, track status, and search the hold board.

## Features

- Upload truck images for hold records.
- Write, update, and search hold reasons.
- Track truck number, driver, shipment reference, location, status, and priority.
- Open WhatsApp with a pre-filled hold update message for the saved phone number.
- Import WhatsApp Business webhook messages automatically into the hold board.
- Test WhatsApp automation locally by pasting a message into the WhatsApp Inbox panel.
- Store uploaded images in `data/uploads`.
- Store records in `data/holds.json`.
- Store WhatsApp imports in `data/whatsapp-messages.json`.
- Runs with plain Node.js and no external dependencies.

## Run Locally

```bash
npm start
```

If PowerShell blocks `npm`, run:

```bash
npm.cmd start
```

Then open:

```text
http://localhost:3000
```

## Deploy

This app can deploy anywhere that supports Node.js 20 or newer.

1. Upload the project files to your server or hosting provider.
2. Set the start command to `npm start`.
3. Set the port with the `PORT` environment variable if your host requires it.
4. Make sure the app can write to the `data` folder so images and records are saved.

## Important Note

The app includes a lightweight reason suggestion helper based on image filename and operator notes. For true computer-vision diagnosis from the image itself, connect a vision AI service to the `/api/holds` creation flow.

The WhatsApp button uses the public `wa.me` link format. It opens WhatsApp with a prepared message, and the operator still confirms sending the message inside WhatsApp.

## WhatsApp Automation

For automatic incoming WhatsApp data, connect a WhatsApp Business Platform webhook to:

```text
https://your-domain.com/webhooks/whatsapp
```

Use this verify token unless you set a custom `WHATSAPP_VERIFY_TOKEN` environment variable:

```text
truck-hold-verify-token
```

Incoming messages are parsed for truck number, shipment, location, driver, reason, status, and priority. If the truck number already exists, the hold is updated. If it does not exist, a new hold is created automatically.
