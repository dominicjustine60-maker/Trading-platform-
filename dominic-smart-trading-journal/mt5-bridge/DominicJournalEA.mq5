//+------------------------------------------------------------------+
//| Dominic Smart Trading Journal - bridge Expert Advisor v2         |
//| Sends: heartbeat (balance, equity), deal history, open positions |
//| and pending orders. It never places, changes or closes trades,   |
//| and it never sends your broker password.                         |
//+------------------------------------------------------------------+
#property copyright "Dominic Smart Trading Journal"
#property version   "2.00"
#property strict

input string ApiUrl           = "https://api.example.com"; // Backend URL, no slash at the end
input string ApiKey           = "";                        // Key shown once when you add the account
input int    HeartbeatSeconds = 30;                        // heartbeat + full sync every N seconds
input int    BatchSize        = 200;                       // deals per request (max 500)

int    g_tick = 0, g_lastSyncTick = 0;
bool   g_dirty = false;
string g_hb = "starting", g_sync = "waiting";

//--- helpers -------------------------------------------------------
string Esc(string s)
  {
   StringReplace(s, "\\", "\\\\");
   StringReplace(s, "\"", "\\\"");
   StringReplace(s, "\r", " ");
   StringReplace(s, "\n", " ");
   StringReplace(s, "\t", " ");
   return s;
  }

string N2(double x) { return DoubleToString(x, 2); }
string N5(double x) { return DoubleToString(x, 5); }

string TerminalId()
  {
   string p = TerminalInfoString(TERMINAL_DATA_PATH);
   int last = -1, pos = 0;
   while((pos = StringFind(p, "\\", pos)) >= 0)
     {
      last = pos;
      pos++;
     }
   return (last >= 0) ? StringSubstr(p, last + 1) : p;
  }

// Broker server time -> UTC seconds. Uses today's server offset, rounded to 15 minutes.
// Note: deals made before a broker daylight-saving change can be off by one hour.
long ServerOffset()
  {
   long off = (long)(TimeTradeServer() - TimeGMT());
   return (long)MathRound(off / 900.0) * 900;
  }

long JsonLong(string json, string key)
  {
   int p = StringFind(json, "\"" + key + "\":");
   if(p < 0)
      return 0;
   p += StringLen(key) + 3;
   while(p < StringLen(json) && StringGetCharacter(json, p) == ' ')
      p++;
   string num = "";
   while(p < StringLen(json))
     {
      ushort c = StringGetCharacter(json, p);
      if(c < '0' || c > '9')
         break;
      num += ShortToString(c);
      p++;
     }
   return StringToInteger(num);
  }

int Call(string method, string path, string body, string &response)
  {
   char post[], result[];
   int n = StringToCharArray(body, post, 0, WHOLE_ARRAY, CP_UTF8);
   if(n > 0)
      ArrayResize(post, n - 1);              // drop the trailing zero byte
   string headers = "Content-Type: application/json\r\nX-API-Key: " + ApiKey + "\r\n";
   string resultHeaders;
   ResetLastError();
   int code = WebRequest(method, ApiUrl + path, headers, 8000, post, result, resultHeaders);
   response = CharArrayToString(result, 0, WHOLE_ARRAY, CP_UTF8);
   return code;
  }

void ShowStatus()
  {
   Comment("Dominic Journal\nHeartbeat: ", g_hb, "\nSync: ", g_sync);
  }

string Describe(int code, string body)
  {
   if(code == -1)
      return "cannot reach server (error " + IntegerToString(GetLastError()) + "). Allow the URL in Tools > Options > Expert Advisors.";
   return "server said " + IntegerToString(code) + " " + body;
  }

//--- heartbeat -----------------------------------------------------
void SendHeartbeat()
  {
   string body = StringFormat(
      "{\"login\":%I64d,\"server\":\"%s\",\"terminal_id\":\"%s\",\"currency\":\"%s\","
      "\"leverage\":%d,\"balance\":%s,\"equity\":%s,\"terminal_connected\":%s}",
      AccountInfoInteger(ACCOUNT_LOGIN), Esc(AccountInfoString(ACCOUNT_SERVER)), Esc(TerminalId()),
      Esc(AccountInfoString(ACCOUNT_CURRENCY)), (int)AccountInfoInteger(ACCOUNT_LEVERAGE),
      N2(AccountInfoDouble(ACCOUNT_BALANCE)), N2(AccountInfoDouble(ACCOUNT_EQUITY)),
      TerminalInfoInteger(TERMINAL_CONNECTED) ? "true" : "false");
   string resp;
   int code = Call("POST", "/bridge/heartbeat", body, resp);
   g_hb = (code == 200) ? "ok at " + TimeToString(TimeLocal(), TIME_SECONDS) : Describe(code, resp);
  }

//--- deals ---------------------------------------------------------
string DealKind(long t)
  {
   switch((int)t)
     {
      case DEAL_TYPE_BUY:        return "buy";
      case DEAL_TYPE_SELL:       return "sell";
      case DEAL_TYPE_BALANCE:    return "balance";
      case DEAL_TYPE_CREDIT:     return "credit";
      case DEAL_TYPE_CHARGE:     return "charge";
      case DEAL_TYPE_CORRECTION: return "correction";
      case DEAL_TYPE_BONUS:      return "bonus";
      default:                   return "other";
     }
  }

string DealEntry(long e)
  {
   switch((int)e)
     {
      case DEAL_ENTRY_IN:     return "in";
      case DEAL_ENTRY_OUT:    return "out";
      case DEAL_ENTRY_INOUT:  return "inout";
      case DEAL_ENTRY_OUT_BY: return "out_by";
      default:                return "";
     }
  }

string DealJson(ulong t, long off)
  {
   return StringFormat(
      "{\"ticket\":%I64u,\"order\":%I64u,\"position_id\":%I64d,\"kind\":\"%s\",\"entry\":\"%s\",\"symbol\":\"%s\","
      "\"volume\":%s,\"price\":%s,\"profit\":%s,\"commission\":%s,\"swap\":%s,\"sl\":%s,\"tp\":%s,"
      "\"magic\":%I64d,\"comment\":\"%s\",\"time\":%I64d}",
      t, (ulong)HistoryDealGetInteger(t, DEAL_ORDER), HistoryDealGetInteger(t, DEAL_POSITION_ID),
      DealKind(HistoryDealGetInteger(t, DEAL_TYPE)), DealEntry(HistoryDealGetInteger(t, DEAL_ENTRY)),
      Esc(HistoryDealGetString(t, DEAL_SYMBOL)),
      N2(HistoryDealGetDouble(t, DEAL_VOLUME)), N5(HistoryDealGetDouble(t, DEAL_PRICE)),
      N2(HistoryDealGetDouble(t, DEAL_PROFIT)), N2(HistoryDealGetDouble(t, DEAL_COMMISSION)),
      N2(HistoryDealGetDouble(t, DEAL_SWAP)), N5(HistoryDealGetDouble(t, DEAL_SL)), N5(HistoryDealGetDouble(t, DEAL_TP)),
      HistoryDealGetInteger(t, DEAL_MAGIC), Esc(HistoryDealGetString(t, DEAL_COMMENT)),
      (long)HistoryDealGetInteger(t, DEAL_TIME) - off);
  }

//--- open positions and pending orders -----------------------------
string PositionsJson(long off)
  {
   string s = "[";
   bool first = true;
   for(int i = 0; i < PositionsTotal(); i++)
     {
      ulong t = PositionGetTicket(i);
      if(t == 0)
         continue;
      bool buy = (PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY);
      string o = StringFormat(
         "{\"ticket\":%I64d,\"kind\":\"position\",\"order_type\":\"%s\",\"symbol\":\"%s\",\"side\":\"%s\","
         "\"volume\":%s,\"open_price\":%s,\"current_price\":%s,\"sl\":%s,\"tp\":%s,\"profit\":%s,\"swap\":%s,"
         "\"magic\":%I64d,\"comment\":\"%s\",\"time\":%I64d}",
         PositionGetInteger(POSITION_IDENTIFIER), buy ? "buy" : "sell", Esc(PositionGetString(POSITION_SYMBOL)),
         buy ? "buy" : "sell", N2(PositionGetDouble(POSITION_VOLUME)), N5(PositionGetDouble(POSITION_PRICE_OPEN)),
         N5(PositionGetDouble(POSITION_PRICE_CURRENT)), N5(PositionGetDouble(POSITION_SL)), N5(PositionGetDouble(POSITION_TP)),
         N2(PositionGetDouble(POSITION_PROFIT)), N2(PositionGetDouble(POSITION_SWAP)),
         PositionGetInteger(POSITION_MAGIC), Esc(PositionGetString(POSITION_COMMENT)),
         (long)PositionGetInteger(POSITION_TIME) - off);
      s += (first ? "" : ",") + o;
      first = false;
     }
   for(int i = 0; i < OrdersTotal(); i++)
     {
      ulong t = OrderGetTicket(i);
      if(t == 0)
         continue;
      long type = OrderGetInteger(ORDER_TYPE);
      string name = "";
      bool buy = true;
      switch((int)type)
        {
         case ORDER_TYPE_BUY_LIMIT:      name = "buy_limit";       buy = true;  break;
         case ORDER_TYPE_SELL_LIMIT:     name = "sell_limit";      buy = false; break;
         case ORDER_TYPE_BUY_STOP:       name = "buy_stop";        buy = true;  break;
         case ORDER_TYPE_SELL_STOP:      name = "sell_stop";       buy = false; break;
         case ORDER_TYPE_BUY_STOP_LIMIT: name = "buy_stop_limit";  buy = true;  break;
         case ORDER_TYPE_SELL_STOP_LIMIT:name = "sell_stop_limit"; buy = false; break;
         default: continue;
        }
      string o = StringFormat(
         "{\"ticket\":%I64u,\"kind\":\"pending\",\"order_type\":\"%s\",\"symbol\":\"%s\",\"side\":\"%s\","
         "\"volume\":%s,\"open_price\":%s,\"current_price\":%s,\"sl\":%s,\"tp\":%s,\"profit\":0,\"swap\":0,"
         "\"magic\":%I64d,\"comment\":\"%s\",\"time\":%I64d}",
         t, name, Esc(OrderGetString(ORDER_SYMBOL)), buy ? "buy" : "sell", N2(OrderGetDouble(ORDER_VOLUME_CURRENT)),
         N5(OrderGetDouble(ORDER_PRICE_OPEN)), N5(OrderGetDouble(ORDER_PRICE_CURRENT)), N5(OrderGetDouble(ORDER_SL)),
         N5(OrderGetDouble(ORDER_TP)), OrderGetInteger(ORDER_MAGIC), Esc(OrderGetString(ORDER_COMMENT)),
         (long)OrderGetInteger(ORDER_TIME_SETUP) - off);
      s += (first ? "" : ",") + o;
      first = false;
     }
   return s + "]";
  }

bool PostSync(string deals, bool backfill, bool withPositions, long off)
  {
   string body = "{\"deals\":[" + deals + "],\"backfill\":" + (backfill ? "true" : "false");
   if(withPositions)
      body += ",\"positions\":" + PositionsJson(off);
   body += "}";
   string resp;
   int code = Call("POST", "/bridge/sync", body, resp);
   if(code != 200)
     {
      g_sync = Describe(code, resp);
      return false;
     }
   g_sync = "ok at " + TimeToString(TimeLocal(), TIME_SECONDS);
   return true;
  }

void SyncNow()
  {
   string state;
   int code = Call("GET", "/bridge/sync-state", "", state);
   if(code != 200)
     {
      g_sync = Describe(code, state);
      return;
     }
   long cursor = JsonLong(state, "last_deal_time");     // UTC seconds of the newest stored deal
   bool backfill = (cursor == 0);
   long off = ServerOffset();
   datetime from = 0;
   if(cursor > 0)
      from = (datetime)MathMax(0, cursor - 86400 + off); // resend the last day; the server ignores duplicates
   if(!HistorySelect(from, TimeCurrent() + 86400))
     {
      g_sync = "cannot read deal history";
      return;
     }
   int total = HistoryDealsTotal(), count = 0, size = (int)MathMin(500, MathMax(1, BatchSize));
   string batch = "";
   for(int i = 0; i < total; i++)
     {
      ulong t = HistoryDealGetTicket(i);
      if(t == 0)
         continue;
      batch += (count > 0 ? "," : "") + DealJson(t, off);
      count++;
      if(count >= size)
        {
         if(!PostSync(batch, backfill, false, off))
            return;
         batch = "";
         count = 0;
        }
     }
   PostSync(batch, backfill, true, off);   // last batch + live snapshot
  }

//--- events --------------------------------------------------------
int OnInit()
  {
   if(StringLen(ApiKey) < 10)
     {
      Alert("Dominic Journal: paste your ApiKey in the EA inputs.");
      return INIT_PARAMETERS_INCORRECT;
     }
   EventSetTimer(1);
   SendHeartbeat();
   SyncNow();
   ShowStatus();
   return INIT_SUCCEEDED;
  }

void OnDeinit(const int reason)
  {
   EventKillTimer();
   Comment("");
  }

void OnTradeTransaction(const MqlTradeTransaction &trans, const MqlTradeRequest &request, const MqlTradeResult &result)
  {
   g_dirty = true;          // a trade changed: sync again within a few seconds
  }

void OnTimer()
  {
   g_tick++;
   if(g_tick % MathMax(5, HeartbeatSeconds) == 0)
     {
      SendHeartbeat();
      SyncNow();
      g_dirty = false;
      g_lastSyncTick = g_tick;
     }
   else if(g_dirty && g_tick - g_lastSyncTick >= 3)
     {
      SyncNow();
      g_dirty = false;
      g_lastSyncTick = g_tick;
     }
   ShowStatus();
  }
//+------------------------------------------------------------------+
