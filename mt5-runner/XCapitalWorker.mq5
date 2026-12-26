//+------------------------------------------------------------------+
//| XCapitalWorker.mq5 - chạy trong bản MT5 riêng của từng khách,     |
//| do mt5-runner/runner.js tự mở. Trao đổi qua tệp trên cùng máy     |
//| (MQL5/Files/xc), không gọi mạng. Tài khoản thật chỉ khi web ghi rõ.|
//+------------------------------------------------------------------+
#property copyright "X Capital"
#property version   "1.10"
#property strict

#define MAGIC 26121401
#define GUARD 3   // số bản chốt chặn; web chỉ đặt lệnh khi đúng số này (cloudRules.js: GUARD)
#define DIR "xc\\"

string g_keys[], g_vals[];
uint   g_beat = 0;

//------------------------------------------------------------------ tệp
bool WriteFile(const string name, const string text)
  {
   uchar data[];
   int len = StringToCharArray(text, data, 0, WHOLE_ARRAY, CP_UTF8) - 1;
   int h = FileOpen(DIR + name + ".tmp", FILE_WRITE | FILE_BIN);
   if(h == INVALID_HANDLE)
      return false;
   if(len > 0)
      FileWriteArray(h, data, 0, len);
   FileClose(h);
   return FileMove(DIR + name + ".tmp", 0, DIR + name, FILE_REWRITE); // đổi tên một lần: bên kia không bao giờ đọc phải tệp dở
  }

string Arg(const string name)
  {
   for(int i = 0; i < ArraySize(g_keys); i++)
      if(g_keys[i] == name)
         return g_vals[i];
   return "";
  }
double Num(const string name) { return StringToDouble(Arg(name)); }
ulong  Id(const string name)  { return (ulong)StringToInteger(Arg(name)); }

string S(string v)
  {
   StringReplace(v, "\\", "\\\\");
   StringReplace(v, "\"", "\\\"");
   for(int i = 0; i < StringLen(v); i++)
      if(StringGetCharacter(v, i) < 32)
         StringSetCharacter(v, i, ' ');
   return "\"" + v + "\"";
  }
string N(const double v) { return MathIsValidNumber(v) ? DoubleToString(v, 8) : "0"; }
string I(const long v)   { return IntegerToString(v); }
string B(const bool v)   { return v ? "true" : "false"; }

// Giờ của sàn thường lệch GMT theo múi giờ: làm tròn 30 phút để đổi ra giờ chuẩn.
long Shift() { return (long)MathRound(((double)((long)TimeTradeServer() - (long)TimeGMT())) / 1800.0) * 1800; }
string Iso(const long serverSeconds)
  {
   MqlDateTime t;
   TimeToStruct((datetime)(serverSeconds - Shift()), t);
   return StringFormat("\"%04d-%02d-%02dT%02d:%02d:%02dZ\"", t.year, t.mon, t.day, t.hour, t.min, t.sec);
  }
datetime FromUtc(const string name) { return (datetime)(StringToInteger(Arg(name)) + Shift()); }

//------------------------------------------------------------------ đọc tài khoản
bool IsDemo() { return AccountInfoInteger(ACCOUNT_TRADE_MODE) == ACCOUNT_TRADE_MODE_DEMO; }

string Account()
  {
   bool canTrade = AccountInfoInteger(ACCOUNT_TRADE_EXPERT) && TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) && MQLInfoInteger(MQL_TRADE_ALLOWED);
   // đăng nhập bằng mật khẩu chỉ xem: sàn báo tài khoản không được giao dịch
   bool investor = !AccountInfoInteger(ACCOUNT_TRADE_ALLOWED);
   return "{\"platform\":\"mt5\",\"guard\":" + I(GUARD) + ",\"login\":" + I(AccountInfoInteger(ACCOUNT_LOGIN)) + ",\"name\":" + S(AccountInfoString(ACCOUNT_NAME))
          + ",\"server\":" + S(AccountInfoString(ACCOUNT_SERVER)) + ",\"broker\":" + S(AccountInfoString(ACCOUNT_COMPANY))
          + ",\"currency\":" + S(AccountInfoString(ACCOUNT_CURRENCY)) + ",\"balance\":" + N(AccountInfoDouble(ACCOUNT_BALANCE))
          + ",\"equity\":" + N(AccountInfoDouble(ACCOUNT_EQUITY)) + ",\"margin\":" + N(AccountInfoDouble(ACCOUNT_MARGIN))
          + ",\"freeMargin\":" + N(AccountInfoDouble(ACCOUNT_MARGIN_FREE)) + ",\"marginLevel\":" + N(AccountInfoDouble(ACCOUNT_MARGIN_LEVEL))
          + ",\"leverage\":" + I(AccountInfoInteger(ACCOUNT_LEVERAGE)) + ",\"investorMode\":" + B(investor) + ",\"tradeAllowed\":" + B(canTrade)
          + ",\"type\":\"" + EnumToString((ENUM_ACCOUNT_TRADE_MODE)AccountInfoInteger(ACCOUNT_TRADE_MODE)) + "\""
          + ",\"marginMode\":\"" + EnumToString((ENUM_ACCOUNT_MARGIN_MODE)AccountInfoInteger(ACCOUNT_MARGIN_MODE)) + "\"}";
  }

string Positions()
  {
   string out = "";
   for(int i = 0; i < PositionsTotal(); i++)
     {
      ulong t = PositionGetTicket(i);
      if(t == 0)
         continue;
      out += (out == "" ? "" : ",") + "{\"id\":\"" + I((long)t) + "\",\"positionId\":\"" + I(PositionGetInteger(POSITION_IDENTIFIER)) + "\",\"type\":\"" + EnumToString((ENUM_POSITION_TYPE)PositionGetInteger(POSITION_TYPE))
             + "\",\"symbol\":" + S(PositionGetString(POSITION_SYMBOL)) + ",\"volume\":" + N(PositionGetDouble(POSITION_VOLUME))
             + ",\"openPrice\":" + N(PositionGetDouble(POSITION_PRICE_OPEN)) + ",\"currentPrice\":" + N(PositionGetDouble(POSITION_PRICE_CURRENT))
             + ",\"stopLoss\":" + N(PositionGetDouble(POSITION_SL)) + ",\"takeProfit\":" + N(PositionGetDouble(POSITION_TP))
             + ",\"profit\":" + N(PositionGetDouble(POSITION_PROFIT)) + ",\"swap\":" + N(PositionGetDouble(POSITION_SWAP))
             + ",\"magic\":" + I(PositionGetInteger(POSITION_MAGIC)) + ",\"clientId\":" + S(PositionGetString(POSITION_COMMENT)) + ",\"time\":" + Iso(PositionGetInteger(POSITION_TIME)) + "}";
     }
   return "[" + out + "]";
  }

string Orders()
  {
   string out = "";
   for(int i = 0; i < OrdersTotal(); i++)
     {
      ulong t = OrderGetTicket(i);
      if(t == 0)
         continue;
      out += (out == "" ? "" : ",") + "{\"id\":\"" + I((long)t) + "\",\"type\":\"" + EnumToString((ENUM_ORDER_TYPE)OrderGetInteger(ORDER_TYPE)) + "\",\"state\":\"" + EnumToString((ENUM_ORDER_STATE)OrderGetInteger(ORDER_STATE))
             + "\",\"symbol\":" + S(OrderGetString(ORDER_SYMBOL)) + ",\"volume\":" + N(OrderGetDouble(ORDER_VOLUME_INITIAL)) + ",\"currentVolume\":" + N(OrderGetDouble(ORDER_VOLUME_CURRENT))
             + ",\"openPrice\":" + N(OrderGetDouble(ORDER_PRICE_OPEN)) + ",\"currentPrice\":" + N(OrderGetDouble(ORDER_PRICE_CURRENT))
             + ",\"stopLoss\":" + N(OrderGetDouble(ORDER_SL)) + ",\"takeProfit\":" + N(OrderGetDouble(ORDER_TP))
             + ",\"magic\":" + I(OrderGetInteger(ORDER_MAGIC)) + ",\"clientId\":" + S(OrderGetString(ORDER_COMMENT)) + ",\"time\":" + Iso(OrderGetInteger(ORDER_TIME_SETUP)) + "}";
     }
   return "[" + out + "]";
  }

string Deals()
  {
   string out = "";
   for(int i = 0; i < HistoryDealsTotal(); i++)
     {
      ulong t = HistoryDealGetTicket(i);
      long type = HistoryDealGetInteger(t, DEAL_TYPE);
      if(t == 0 || (type != DEAL_TYPE_BUY && type != DEAL_TYPE_SELL))
         continue;
      out += (out == "" ? "" : ",") + "{\"id\":\"" + I((long)t) + "\",\"positionId\":\"" + I(HistoryDealGetInteger(t, DEAL_POSITION_ID)) + "\",\"orderId\":\"" + I(HistoryDealGetInteger(t, DEAL_ORDER))
             + "\",\"entryType\":\"" + EnumToString((ENUM_DEAL_ENTRY)HistoryDealGetInteger(t, DEAL_ENTRY)) + "\",\"reason\":\"" + EnumToString((ENUM_DEAL_REASON)HistoryDealGetInteger(t, DEAL_REASON))
             + "\",\"price\":" + N(HistoryDealGetDouble(t, DEAL_PRICE)) + ",\"volume\":" + N(HistoryDealGetDouble(t, DEAL_VOLUME)) + ",\"profit\":" + N(HistoryDealGetDouble(t, DEAL_PROFIT))
             + ",\"swap\":" + N(HistoryDealGetDouble(t, DEAL_SWAP)) + ",\"commission\":" + N(HistoryDealGetDouble(t, DEAL_COMMISSION) + HistoryDealGetDouble(t, DEAL_FEE))
             + ",\"magic\":" + I(HistoryDealGetInteger(t, DEAL_MAGIC)) + ",\"symbol\":" + S(HistoryDealGetString(t, DEAL_SYMBOL)) + ",\"type\":\"" + (type == DEAL_TYPE_BUY ? "DEAL_TYPE_BUY" : "DEAL_TYPE_SELL") + "\",\"clientId\":" + S(HistoryDealGetString(t, DEAL_COMMENT)) + ",\"time\":" + Iso(HistoryDealGetInteger(t, DEAL_TIME)) + "}";
     }
   return "[" + out + "]";
  }

string HistoryOrder(const ulong t)
  {
   return "{\"id\":\"" + I((long)t) + "\",\"type\":\"" + EnumToString((ENUM_ORDER_TYPE)HistoryOrderGetInteger(t, ORDER_TYPE)) + "\",\"state\":\"" + EnumToString((ENUM_ORDER_STATE)HistoryOrderGetInteger(t, ORDER_STATE))
          + "\",\"positionId\":\"" + (HistoryOrderGetInteger(t, ORDER_POSITION_ID) > 0 ? I(HistoryOrderGetInteger(t, ORDER_POSITION_ID)) : "") + "\",\"symbol\":" + S(HistoryOrderGetString(t, ORDER_SYMBOL))
          + ",\"magic\":" + I(HistoryOrderGetInteger(t, ORDER_MAGIC)) + ",\"volume\":" + N(HistoryOrderGetDouble(t, ORDER_VOLUME_INITIAL)) + ",\"clientId\":" + S(HistoryOrderGetString(t, ORDER_COMMENT)) + ",\"time\":" + Iso(HistoryOrderGetInteger(t, ORDER_TIME_SETUP)) + "}";
  }

string HistoryOrders()
  {
   string out = "";
   for(int i = 0; i < HistoryOrdersTotal(); i++)
     {
      ulong t = HistoryOrderGetTicket(i);
      if(t > 0)
         out += (out == "" ? "" : ",") + HistoryOrder(t);
     }
   return "[" + out + "]";
  }

string GoldSymbols()
  {
   string out = "";
   for(int i = 0; i < SymbolsTotal(false); i++)
     {
      string name = SymbolName(i, false), up = name;
      StringToUpper(up);
      if(StringFind(up, "XAU") >= 0 || StringFind(up, "GOLD") >= 0)
         out += (out == "" ? "" : ",") + S(name);
     }
   return "[" + out + "]";
  }

string Specification(const string s)
  {
   long exp = SymbolInfoInteger(s, SYMBOL_EXPIRATION_MODE);
   return "{\"symbol\":" + S(s) + ",\"digits\":" + I(SymbolInfoInteger(s, SYMBOL_DIGITS)) + ",\"tickSize\":" + N(SymbolInfoDouble(s, SYMBOL_TRADE_TICK_SIZE)) + ",\"point\":" + N(SymbolInfoDouble(s, SYMBOL_POINT))
          + ",\"contractSize\":" + N(SymbolInfoDouble(s, SYMBOL_TRADE_CONTRACT_SIZE)) + ",\"minVolume\":" + N(SymbolInfoDouble(s, SYMBOL_VOLUME_MIN)) + ",\"maxVolume\":" + N(SymbolInfoDouble(s, SYMBOL_VOLUME_MAX))
          + ",\"volumeStep\":" + N(SymbolInfoDouble(s, SYMBOL_VOLUME_STEP)) + ",\"stopsLevel\":" + I(SymbolInfoInteger(s, SYMBOL_TRADE_STOPS_LEVEL)) + ",\"profitCurrency\":" + S(SymbolInfoString(s, SYMBOL_CURRENCY_PROFIT))
          + ",\"tradeMode\":\"" + EnumToString((ENUM_SYMBOL_TRADE_MODE)SymbolInfoInteger(s, SYMBOL_TRADE_MODE)) + "\",\"allowedExpirationModes\":[" + ((exp & SYMBOL_EXPIRATION_SPECIFIED) != 0 ? "\"SYMBOL_EXPIRATION_SPECIFIED\"" : "") + "]}";
  }

string Candles(const string s, const string tf, const int count)
  {
   ENUM_TIMEFRAMES p = tf == "1m" ? PERIOD_M1 : tf == "15m" ? PERIOD_M15 : tf == "1h" ? PERIOD_H1 : tf == "4h" ? PERIOD_H4 : tf == "1d" ? PERIOD_D1 : PERIOD_M5;
   MqlRates r[];
   int n = CopyRates(s, p, 0, MathMin(count, 1000), r);
   string out = "";
   for(int i = 0; i < n; i++)
      out += (i ? "," : "") + "{\"time\":" + Iso((long)r[i].time) + ",\"open\":" + N(r[i].open) + ",\"high\":" + N(r[i].high) + ",\"low\":" + N(r[i].low) + ",\"close\":" + N(r[i].close) + "}";
   return "[" + out + "]";
  }

//------------------------------------------------------------------ giao dịch
string CodeName(const uint c)
  {
   switch(c)
     {
      case 10004: return "TRADE_RETCODE_REQUOTE";
      case 10006: return "TRADE_RETCODE_REJECT";
      case 10007: return "TRADE_RETCODE_CANCEL";
      case 10008: return "TRADE_RETCODE_PLACED";
      case 10009: return "TRADE_RETCODE_DONE";
      case 10010: return "TRADE_RETCODE_DONE_PARTIAL";
      case 10011: return "TRADE_RETCODE_UNKNOWN";        // lỗi xử lý chung: chưa chắc sàn có nhận hay không
      case 10012: return "TRADE_RETCODE_TIMEOUT";
      case 10013: return "TRADE_RETCODE_INVALID";
      case 10014: return "TRADE_RETCODE_INVALID_VOLUME";
      case 10015: return "TRADE_RETCODE_INVALID_PRICE";
      case 10016: return "TRADE_RETCODE_INVALID_STOPS";
      case 10017: return "TRADE_RETCODE_TRADE_DISABLED";
      case 10018: return "TRADE_RETCODE_MARKET_CLOSED";
      case 10019: return "TRADE_RETCODE_NO_MONEY";
      case 10020: return "TRADE_RETCODE_PRICE_CHANGED";
      case 10021: return "TRADE_RETCODE_PRICE_OFF";
      case 10022: return "TRADE_RETCODE_INVALID_EXPIRATION";
      case 10023: return "TRADE_RETCODE_ORDER_CHANGED";
      case 10024: return "TRADE_RETCODE_TOO_MANY_REQUESTS";
      case 10025: return "TRADE_RETCODE_NO_CHANGES";
      case 10026: return "TRADE_RETCODE_SERVER_DISABLES_AT";
      case 10027: return "TRADE_RETCODE_CLIENT_DISABLES_AT";
      case 10028: return "TRADE_RETCODE_LOCKED";
      case 10029: return "TRADE_RETCODE_FROZEN";
      case 10030: return "TRADE_RETCODE_INVALID_FILL";
      case 10031: return "TRADE_RETCODE_DISCONNECTED_DURING_TRADE"; // mất mạng giữa chừng: phải dò lại, không gửi lại
      case 10033: return "TRADE_RETCODE_LIMIT_ORDERS";
      case 10034: return "TRADE_RETCODE_LIMIT_VOLUME";
      case 10036: return "TRADE_RETCODE_POSITION_CLOSED";
      case 0:     return "TRADE_RETCODE_UNKNOWN";
     }
   return "TRADE_RETCODE_" + IntegerToString(c);
  }
string Result(const string code, const string msg, const ulong order = 0, const ulong position = 0)
  {
   return "{\"stringCode\":\"" + code + "\",\"message\":" + S(msg) + ",\"orderId\":\"" + (order > 0 ? I((long)order) : "") + "\",\"positionId\":\"" + (position > 0 ? I((long)position) : "") + "\"}";
  }

ENUM_ORDER_TYPE_FILLING Filling(const string s)
  {
   long f = SymbolInfoInteger(s, SYMBOL_FILLING_MODE);
   return (f & SYMBOL_FILLING_FOK) != 0 ? ORDER_FILLING_FOK : (f & SYMBOL_FILLING_IOC) != 0 ? ORDER_FILLING_IOC : ORDER_FILLING_RETURN;
  }

string Send(MqlTradeRequest &q, const ulong position = 0)
  {
   MqlTradeResult r;
   ZeroMemory(r);
   ResetLastError();
   bool ok = OrderSend(q, r);
   int err = GetLastError();
   if(r.retcode == 10030) // sàn chắc chắn chưa nhận: thử cách khớp khác
     {
      q.type_filling = q.type_filling == ORDER_FILLING_RETURN ? ORDER_FILLING_IOC : ORDER_FILLING_RETURN;
      ZeroMemory(r);
      ok = OrderSend(q, r);
      err = GetLastError();
     }
   ulong pos = position;
   if(ok && pos == 0 && q.action == TRADE_ACTION_DEAL)
     {
      if(r.deal > 0 && HistoryDealSelect(r.deal))
         pos = (ulong)HistoryDealGetInteger(r.deal, DEAL_POSITION_ID);
      else
         pos = r.order; // tài khoản hedging: mã vị thế chính là mã lệnh mở
     }
   Print("X Capital ", EnumToString(q.action), " ", q.symbol, " ", q.volume, " -> ", r.retcode, " ", r.comment, " err=", err);
   return Result(CodeName(r.retcode), r.comment != "" ? r.comment : "err " + IntegerToString(err), r.order, pos);
  }

string Trade()
  {
   // web phải nói rõ đây là tài khoản tiền thật; không khớp thì không đặt
   if(!IsDemo() && Arg("allowReal") != "true")
      return Result("TRADE_RETCODE_TRADE_DISABLED", "tai khoan tien that chua duoc cho phep");
   if(!TerminalInfoInteger(TERMINAL_CONNECTED))
      return Result("TRADE_RETCODE_DISCONNECTED_BEFORE_TRADE", "chua ket noi san");
   string a = Arg("actionType");
   MqlTradeRequest q;
   ZeroMemory(q);
   q.magic = MAGIC;
   if(a == "ORDER_TYPE_BUY" || a == "ORDER_TYPE_SELL" || a == "ORDER_TYPE_BUY_LIMIT" || a == "ORDER_TYPE_SELL_LIMIT")
     {
      bool buy = StringFind(a, "BUY") >= 0, limit = StringFind(a, "LIMIT") >= 0;
      q.symbol = Arg("symbol");
      q.volume = Num("volume");
      q.sl = Num("stopLoss");
      q.tp = Num("takeProfit");
      q.comment = Arg("clientId");
      if(q.sl <= 0 || q.tp <= 0)
         return Result("TRADE_RETCODE_INVALID_STOPS", "thieu SL hoac TP");
      if(StringFind(q.comment, "XC_XAU_") != 0)
         return Result("TRADE_RETCODE_INVALID", "thieu ma lenh");
      if(!SymbolSelect(q.symbol, true))
         return Result("TRADE_RETCODE_INVALID", "khong co ma nay");
      // chốt chặn cuối, tính bằng chính số liệu của sàn ngay trước khi gửi
      MqlTick now;
      if(!SymbolInfoTick(q.symbol, now) || now.ask <= 0 || now.bid <= 0)
         return Result("TRADE_RETCODE_PRICE_OFF", "chua co gia");
      double at = limit ? Num("openPrice") : (buy ? now.ask : now.bid);
      if((buy && (q.sl >= at || q.tp <= at)) || (!buy && (q.sl <= at || q.tp >= at)))
         return Result("TRADE_RETCODE_INVALID_STOPS", "SL hoac TP sai phia");
      if(!limit && Num("maxDrift") > 0 && MathAbs(at - Num("refPrice")) > Num("maxDrift"))
         return Result("XC_PRICE_MOVED", "gia da chay khoi muc khach xac nhan");
      double loss = 0;
      if(Num("maxLoss") <= 0 || !OrderCalcProfit(buy ? ORDER_TYPE_BUY : ORDER_TYPE_SELL, q.symbol, q.volume, at, q.sl, loss) || loss >= 0)
         return Result("XC_RISK_UNKNOWN", "khong tinh duoc rui ro");
      if(-loss > Num("maxLoss"))
         return Result("XC_RISK_LIMIT", "lo tai SL " + DoubleToString(-loss, 2) + " vuot " + DoubleToString(Num("maxLoss"), 2));
      // cùng một mã lệnh thì không bao giờ gửi lần hai
      string once = "XC_" + q.comment;
      if(GlobalVariableCheck(once))
         return Result("TRADE_RETCODE_UNKNOWN", "lenh nay da duoc gui truoc do");
      GlobalVariableSet(once, (double)TimeGMT());
      GlobalVariablesFlush();
      q.type = limit ? (buy ? ORDER_TYPE_BUY_LIMIT : ORDER_TYPE_SELL_LIMIT) : (buy ? ORDER_TYPE_BUY : ORDER_TYPE_SELL);
      if(limit)
        {
         q.action = TRADE_ACTION_PENDING;
         q.price = Num("openPrice");
         q.type_filling = ORDER_FILLING_RETURN;
         q.type_time = ORDER_TIME_GTC;
         if(Arg("expires") != "")
           {
            q.type_time = ORDER_TIME_SPECIFIED;
            q.expiration = FromUtc("expires");
           }
        }
      else
        {
         MqlTick t;
         if(!SymbolInfoTick(q.symbol, t))
            return Result("TRADE_RETCODE_PRICE_OFF", "chua co gia");
         q.action = TRADE_ACTION_DEAL;
         q.price = buy ? t.ask : t.bid;
         q.deviation = (ulong)Num("slippage");
         q.type_filling = Filling(q.symbol);
        }
      return Send(q);
     }
   if(a == "ORDER_CANCEL" || a == "ORDER_MODIFY")
     {
      q.order = Id("orderId");
      if(!OrderSelect(q.order))
         return Result("TRADE_RETCODE_INVALID", "khong con lenh cho nay");
      q.symbol = OrderGetString(ORDER_SYMBOL);
      if(a == "ORDER_CANCEL")
         q.action = TRADE_ACTION_REMOVE;
      else
        {
         q.action = TRADE_ACTION_MODIFY;
         q.price = Num("openPrice");
         q.sl = Num("stopLoss");
         q.tp = Num("takeProfit");
         q.type_time = (ENUM_ORDER_TYPE_TIME)OrderGetInteger(ORDER_TYPE_TIME);
         q.expiration = (datetime)OrderGetInteger(ORDER_TIME_EXPIRATION);
         if(q.sl <= 0 || q.tp <= 0)
            return Result("TRADE_RETCODE_INVALID_STOPS", "thieu SL hoac TP");
        }
      return Send(q);
     }
   if(a == "POSITION_MODIFY" || a == "POSITION_CLOSE_ID" || a == "POSITION_PARTIAL")
     {
      ulong p = Id("positionId");
      if(!PositionSelectByTicket(p))
         return Result("TRADE_RETCODE_POSITION_CLOSED", "vi the da dong");
      q.position = p;
      q.symbol = PositionGetString(POSITION_SYMBOL);
      if(a == "POSITION_MODIFY")
        {
         q.action = TRADE_ACTION_SLTP;
         q.sl = Num("stopLoss");
         q.tp = Num("takeProfit");
         if(q.sl <= 0 || q.tp <= 0)
            return Result("TRADE_RETCODE_INVALID_STOPS", "thieu SL hoac TP");
         return Send(q, p);
        }
      bool isBuy = PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY;
      double have = PositionGetDouble(POSITION_VOLUME);
      q.volume = a == "POSITION_PARTIAL" ? Num("volume") : have;
      if(q.volume <= 0 || q.volume > have + 1e-9)
         return Result("TRADE_RETCODE_INVALID_VOLUME", "khoi luong khong hop le");
      MqlTick t;
      if(!SymbolInfoTick(q.symbol, t))
         return Result("TRADE_RETCODE_PRICE_OFF", "chua co gia");
      q.action = TRADE_ACTION_DEAL;
      q.type = isBuy ? ORDER_TYPE_SELL : ORDER_TYPE_BUY;
      q.price = isBuy ? t.bid : t.ask;
      q.deviation = 100;
      q.type_filling = Filling(q.symbol);
      return Send(q, p);
     }
   return Result("TRADE_RETCODE_INVALID", "lenh la");
  }

//------------------------------------------------------------------ nhận yêu cầu
string Run()
  {
   string op = Arg("op"), s = Arg("symbol");
   if(op == "trade")
      return Trade();
   if(!TerminalInfoInteger(TERMINAL_CONNECTED))
      return "{\"notConnected\":true}";
   if(op == "account")
      return Account();
   if(op == "positions")
      return Positions();
   if(op == "orders")
      return Orders();
   if(op == "symbols")
      return GoldSymbols();
   if(op == "deals-position")
      return HistorySelectByPosition((long)Id("id")) ? Deals() : "[]";
   if(op == "deals-time")
      return HistorySelect(FromUtc("from"), FromUtc("to")) ? Deals() : "[]";
   if(op == "orders-time")
      return HistorySelect(FromUtc("from"), FromUtc("to")) ? HistoryOrders() : "[]";
   if(op == "order-ticket")
      return HistoryOrderSelect(Id("id")) ? "[" + HistoryOrder(Id("id")) + "]" : "[]";
   if(s != "" && !SymbolSelect(s, true))
      return "{\"notFound\":true}";
   if(op == "spec")
      return Specification(s);
   if(op == "candles")
      return Candles(s, Arg("tf"), (int)Num("limit"));
   if(op == "price")
     {
      MqlTick t;
      if(!SymbolInfoTick(s, t) || t.time == 0)
         return "{\"notFound\":true}";
      return "{\"symbol\":" + S(s) + ",\"bid\":" + N(t.bid) + ",\"ask\":" + N(t.ask) + ",\"profitTickValue\":" + N(SymbolInfoDouble(s, SYMBOL_TRADE_TICK_VALUE_PROFIT))
             + ",\"lossTickValue\":" + N(SymbolInfoDouble(s, SYMBOL_TRADE_TICK_VALUE_LOSS)) + ",\"time\":" + Iso((long)t.time) + "}";
     }
   return "{\"notFound\":true}";
  }

void Serve(const string file)
  {
   int h = FileOpen(DIR + "in\\" + file, FILE_READ | FILE_TXT | FILE_ANSI, 0, CP_UTF8);
   if(h == INVALID_HANDLE)
      return;
   ArrayResize(g_keys, 0);
   ArrayResize(g_vals, 0);
   while(!FileIsEnding(h))
     {
      string line = FileReadString(h);
      int eq = StringFind(line, "=");
      if(eq <= 0)
         continue;
      int n = ArraySize(g_keys);
      ArrayResize(g_keys, n + 1);
      ArrayResize(g_vals, n + 1);
      g_keys[n] = StringSubstr(line, 0, eq);
      g_vals[n] = StringSubstr(line, eq + 1);
     }
   FileClose(h);
   // xoá TRƯỚC khi làm: MT5 có tắt giữa chừng thì lệnh cũng không bị chạy lại
   if(!FileDelete(DIR + "in\\" + file))
      return;
   string out = (long)TimeGMT() > StringToInteger(Arg("until")) ? "{\"expired\":true}" : Run();
   WriteFile("out\\" + file, out);
  }

void Beat()
  {
   if(g_beat != 0 && GetTickCount() - g_beat < 1000)
      return;
   g_beat = GetTickCount();
   WriteFile("beat.json", "{\"connected\":" + B((bool)TerminalInfoInteger(TERMINAL_CONNECTED)) + ",\"login\":\"" + I(AccountInfoInteger(ACCOUNT_LOGIN)) + "\",\"server\":" + S(AccountInfoString(ACCOUNT_SERVER)) + "}");
  }

int OnInit()
  {
   FolderCreate("xc");
   FolderCreate("xc\\in");
   FolderCreate("xc\\out");
   EventSetMillisecondTimer(100);
   Beat();
   return INIT_SUCCEEDED;
  }
void OnDeinit(const int reason) { EventKillTimer(); }
void OnTick() { }

void OnTimer()
  {
   Beat();
   string names[], name;
   long f = FileFindFirst(DIR + "in\\*.txt", name);
   if(f == INVALID_HANDLE)
      return;
   do
     {
      int n = ArraySize(names);
      ArrayResize(names, n + 1);
      names[n] = name;
     }
   while(FileFindNext(f, name));
   FileFindClose(f);
   for(int i = 0; i < ArraySize(names); i++)
      Serve(names[i]);
  }
//+------------------------------------------------------------------+
