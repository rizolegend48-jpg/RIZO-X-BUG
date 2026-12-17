RIZO MD - Baileys pairing repair

Changes:
- Fixed Linux case-sensitive sessionmanager.js imports.
- Pairing code is requested only after Baileys emits its QR/ready update.
- Added registered-session guard and pairing timeout/error reporting.
- Pinned @whiskeysockets/baileys to 6.7.18.
- Preserved normal menu, ping, alive, website assets, and other project files.

Deploy notes:
1. Extract the ZIP and upload its contents to your project repository.
2. Run npm install, then deploy with the existing Railway configuration.
3. Use one fresh pairing attempt; enter the same account number with country code, digits only.
4. Keep the sessions directory on persistent storage if you need sessions to survive redeploys.

Important:
- Pairing depends on WhatsApp and Baileys protocol compatibility; code generation alone cannot guarantee that WhatsApp accepts a link.
- The crash/bug/spam payload command files from the original archive are not included or loaded.
- Syntax checks were run. A live WhatsApp pairing and Railway deployment were not tested.
