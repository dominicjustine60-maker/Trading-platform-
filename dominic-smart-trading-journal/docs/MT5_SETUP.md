# Connecting an MT5 account

1. In the journal open **MT5 Connections**, press **Add account**, fill in the name, broker, account number and server.
2. Copy the **bridge key**. It is shown only once. If you lose it, use **New key**.
3. On the computer or VPS that runs MT5:
   - Copy `DominicJournalEA.mq5` into `MQL5/Experts`, open MetaEditor and press Compile.
   - In MT5: Tools > Options > Expert Advisors > tick **Allow WebRequest for listed URL** and add your backend URL.
   - Drag the EA onto any chart. Set `ApiUrl` and `ApiKey`. Make sure **Algo Trading** is on.
4. Within about 30 seconds the account shows **Connected**. If the terminal closes or loses internet, it turns **Stale** after 60 s and **Disconnected** after 3 minutes, and you get a notification.

One EA per account (one chart per terminal). Several terminals = several MT5 installs, each with its own key.

## What the EA sends (version 2)
- **Heartbeat** every 30 s: balance, equity, currency, leverage, and whether the terminal is connected to the broker.
- **Deal history.** The first run sends all history (no notifications). After that it sends new deals, and within about 3 seconds of any trade event. The server ignores duplicates, so resending is safe.
- **Open positions and pending orders** with every sync.

It only reads data. It never trades and never sends a password.

## Things to know
- MT5 deal times are broker server time. The EA converts them to UTC with the server's current offset. If your broker changes its clock (daylight saving), deals from before the change can be off by one hour. Exness uses GMT+0 all year, so no issue there.
- Netting accounts: a reversal deal is treated as a plain close. Hedging accounts are fully supported.
- The Python bridge (`bridge.py`) still sends heartbeats only. For trade sync use the EA.
- Credits, bonuses, charges and corrections are stored but never counted as trading profit. Deposits and withdrawals appear only in the daily deposit and withdrawal figures.
