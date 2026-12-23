//+------------------------------------------------------------------+
//| XCapitalBridge.mq5 - cầu nối giữa web X Capital và MT5            |
//| Web không giữ mật khẩu sàn: EA tự hỏi máy chủ, tự kiểm tra rồi    |
//| mới đặt lệnh. BẢN NÀY CHỈ CHẠY TRÊN TÀI KHOẢN DEMO.              |
//| Cài: Tools > Options > Expert Advisors > Allow WebRequest, thêm   |
//| đúng địa chỉ web. Xem mt5/README.md.                              |
//+------------------------------------------------------------------+
#property copyright "X Capital"
#property version   "1.00"
#property strict

#include <Trade\Trade.mqh>

input string ServerUrl           = "https://xcapitalfx.net"; // Địa chỉ web
input string PairCode            = "";      // Mã ghép nối lấy trên web (chỉ cần lần đầu)
input string TradeSymbol         = "";      // Mã vàng của sàn (để trống = tự tìm)
input double MaxLot              = 0.10;    // GIỚI HẠN: lot tối đa mỗi lệnh
input int    MaxOrdersPerDay     = 5;       // GIỚI HẠN: số lệnh tối đa mỗi ngày
input double MaxDailyLossPercent = 5.0;     // GIỚI HẠN: lỗ tối đa trong ngày (% số dư)
input double MaxPriceOffset      = 5.0;     // Giá sàn lệch giá web tối đa (USD)
input double MaxSpread           = 1.0;     // Spread tối đa (USD)
input bool   ConfirmOnTerminal   = false;   // Hỏi xác nhận trên MT5 trước khi đặt
input int    PollSeconds         = 3;       // Chu kỳ hỏi máy chủ (giây)

#define MAGIC 26121400

CTrade  trade;
string  g_key = "";
string  g_symbol = "";
int     g_polls = 0;
bool    g_stopped = false;

//------------------------------------------------------------------ tiện ích
string KeyFile() { return "xcapital_" + IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN)) + ".key"; }

bool IsDemo() { return AccountInfoInteger(ACCOUNT_TRADE_MODE) == ACCOUNT_TRADE_MODE_DEMO; }

string Esc(string s)
  {
   StringReplace(s, "\\", "\\\\");
   StringReplace(s, "\"", "\\\"");
   return s;
  }

string FindSymbol()
  {
   if(TradeSymbol != "" && SymbolSelect(TradeSymbol, true))
      return TradeSymbol;
   string guesses[] = {"XAUUSD", "XAUUSDm", "XAUUSD.", "XAUUSD.r", "GOLD", "XAUUSDc"};
   for(int i = 0; i < ArraySize(guesses); i++)
      if(SymbolSelect(guesses[i], true))
         return guesses[i];
   for(int i = 0; i < SymbolsTotal(false); i++)
     {
      string name = SymbolName(i, false);
      if(StringFind(name, "XAUUSD") >= 0 && SymbolSelect(name, true))
         return name;
     }
   return "";
  }

int g_lastError = 0;   // mã lỗi MT5 của lần WebRequest thất bại gần nhất

// Gửi JSON, nhận văn bản từng dòng. Trả về mã HTTP (-1 nếu MT5 không gọi được máy chủ).
int Http(const string path, const string json, string &reply)
  {
   char data[], result[];
   string headers = "Content-Type: application/json\r\n";
   if(g_key != "")
      headers += "X-EA-Key: " + g_key + "\r\n";
   int len = StringToCharArray(json, data, 0, WHOLE_ARRAY, CP_UTF8);
   ArrayResize(data, MathMax(0, len - 1));
   string response_headers;
   ResetLastError();
   int status = WebRequest("POST", ServerUrl + path, headers, 8000, data, result, response_headers);
   if(status == -1)
     {
      g_lastError = GetLastError();
      Print("Không gọi được máy chủ, mã lỗi MT5 ", g_lastError, ". Kiểm tra mục Allow WebRequest và địa chỉ web.");
      return -1;
     }
   reply = CharArrayToString(result, 0, WHOLE_ARRAY, CP_UTF8);
   return status;
  }

string Value(const string reply, const string name)
  {
   string lines[];
   int n = StringSplit(reply, '\n', lines);
   for(int i = 0; i < n; i++)
      if(StringFind(lines[i], name + "=") == 0)
         return StringSubstr(lines[i], StringLen(name) + 1);
   return "";
  }

void Report(const string id, const string status, const string message, const ulong ticket = 0, const double lot = 0, const double price = 0, const double sl = 0, const double tp = 0)
  {
   string json = StringFormat("{\"orderId\":\"%s\",\"status\":\"%s\",\"message\":\"%s\",\"ticket\":\"%I64u\",\"lot\":%.2f,\"price\":%.3f,\"sl\":%.3f,\"tp\":%.3f}",
                              id, status, Esc(message), ticket, lot, price, sl, tp);
   string reply;
   int code = Http("/api/ea/report", json, reply);
   if(code != 200)
      Print("Không báo được trạng thái lệnh ", id, " (", code, ")");
  }

//------------------------------------------------------------------ ghép nối
bool LoadKey()
  {
   int h = FileOpen(KeyFile(), FILE_READ | FILE_TXT | FILE_ANSI);
   if(h == INVALID_HANDLE)
      return false;
   g_key = FileReadString(h);
   FileClose(h);
   return g_key != "";
  }

bool Pair()
  {
   if(PairCode == "")
     {
      Alert("X Capital: hãy nhập mã ghép nối (lấy trên web, mục Kết nối MT5).");
      return false;
     }
   string json = StringFormat("{\"code\":\"%s\",\"account\":\"%I64d\",\"server\":\"%s\",\"broker\":\"%s\"}",
                              Esc(PairCode), AccountInfoInteger(ACCOUNT_LOGIN),
                              Esc(AccountInfoString(ACCOUNT_SERVER)), Esc(AccountInfoString(ACCOUNT_COMPANY)));
   string reply;
   int code = Http("/api/ea/pair", json, reply);
   if(code == -1)
     {
      Alert("X Capital: MT5 không gọi được ", ServerUrl, " (lỗi ", g_lastError, ").\n",
            g_lastError == 4014 ? "Hãy thêm đúng địa chỉ này vào Tools > Options > Expert Advisors > Allow WebRequest."
                                : "Kiểm tra web đang chạy và địa chỉ có đúng không.");
      return false;
     }
   if(code != 200)
     {
      Alert("X Capital: ghép nối thất bại (máy chủ trả ", code, "). Mã sai hoặc đã hết hạn, hãy lấy mã mới trên web.");
      return false;
     }
   g_key = Value(reply, "key");
   int h = FileOpen(KeyFile(), FILE_WRITE | FILE_TXT | FILE_ANSI);
   if(h != INVALID_HANDLE)
     {
      FileWriteString(h, g_key);
      FileClose(h);
     }
   Print("X Capital: ghép nối thành công.");
   return g_key != "";
  }

//------------------------------------------------------------------ giới hạn trên máy khách
datetime DayStart() { return StringToTime(TimeToString(TimeTradeServer(), TIME_DATE)); }

int OrdersToday()
  {
   string name = "XCN_" + TimeToString(TimeTradeServer(), TIME_DATE);
   return GlobalVariableCheck(name) ? (int)GlobalVariableGet(name) : 0;
  }

void CountOrder()
  {
   string name = "XCN_" + TimeToString(TimeTradeServer(), TIME_DATE);
   GlobalVariableSet(name, OrdersToday() + 1);
  }

// Lãi/lỗ trong ngày của các lệnh do EA đặt (đã đóng + đang mở).
double TodayProfit()
  {
   double total = 0;
   if(HistorySelect(DayStart(), TimeTradeServer() + 60))
      for(int i = 0; i < HistoryDealsTotal(); i++)
        {
         ulong deal = HistoryDealGetTicket(i);
         if(HistoryDealGetInteger(deal, DEAL_MAGIC) != MAGIC)
            continue;
         total += HistoryDealGetDouble(deal, DEAL_PROFIT) + HistoryDealGetDouble(deal, DEAL_SWAP) + HistoryDealGetDouble(deal, DEAL_COMMISSION);
        }
   for(int i = 0; i < PositionsTotal(); i++)
     {
      ulong ticket = PositionGetTicket(i);
      if(ticket > 0 && PositionGetInteger(POSITION_MAGIC) == MAGIC)
         total += PositionGetDouble(POSITION_PROFIT);
     }
   return total;
  }

double RoundPrice(const double price)
  {
   double tick = SymbolInfoDouble(g_symbol, SYMBOL_TRADE_TICK_SIZE);
   int digits = (int)SymbolInfoInteger(g_symbol, SYMBOL_DIGITS);
   return NormalizeDouble(tick > 0 ? MathRound(price / tick) * tick : price, digits);
  }

//------------------------------------------------------------------ đặt lệnh
// order;id;BUY|SELL;LIMIT|MARKET;entry;sl;tp;webPrice;riskPercent;expiresUtc
void Execute(const string line)
  {
   string f[];
   if(StringSplit(line, ';', f) < 10)
      return;
   string id = f[1];
   if(GlobalVariableCheck("XC_" + id))   // đã xử lý rồi: không bao giờ đặt hai lần
      return;
   GlobalVariableSet("XC_" + id, (double)TimeGMT());

   bool buy = f[2] == "BUY";
   bool pending = f[3] == "LIMIT";
   double entry = StringToDouble(f[4]);
   double sl = StringToDouble(f[5]);
   double tp = StringToDouble(f[6]);
   double web = StringToDouble(f[7]);
   double risk = StringToDouble(f[8]);
   long expires = StringToInteger(f[9]);

   if(!IsDemo())                               { Report(id, "rejected", "EA chỉ đặt lệnh trên tài khoản demo"); return; }
   if(g_stopped)                               { Report(id, "cancelled", "Đang dừng khẩn cấp"); return; }
   if(!MQLInfoInteger(MQL_TRADE_ALLOWED) || !TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) || !AccountInfoInteger(ACCOUNT_TRADE_EXPERT))
     { Report(id, "rejected", "MT5 chưa cho phép EA giao dịch (AutoTrading)"); return; }
   if((long)TimeGMT() >= expires)              { Report(id, "expired", "Tín hiệu đã hết hạn"); return; }
   if(sl <= 0 || tp <= 0)                      { Report(id, "rejected", "Thiếu SL hoặc TP"); return; }
   if(OrdersToday() >= MaxOrdersPerDay)        { Report(id, "rejected", "Vượt số lệnh tối đa trong ngày (giới hạn EA)"); return; }
   double balance = AccountInfoDouble(ACCOUNT_BALANCE);
   if(TodayProfit() <= -balance * MaxDailyLossPercent / 100.0)
     { Report(id, "rejected", "Đã chạm mức lỗ tối đa trong ngày (giới hạn EA)"); return; }

   MqlTick tick;
   if(!SymbolInfoTick(g_symbol, tick))         { Report(id, "rejected", "Không lấy được giá của sàn"); return; }
   if(tick.ask - tick.bid > MaxSpread)         { Report(id, "rejected", "Spread đang quá rộng"); return; }

   // giá sàn khác giá web: dời cả ba mức theo độ lệch hiện tại, giữ nguyên khoảng cách SL/TP
   double offset = (tick.bid + tick.ask) / 2.0 - web;
   if(web <= 0 || MathAbs(offset) > MaxPriceOffset)
     { Report(id, "rejected", StringFormat("Giá sàn lệch giá web %.2f, vượt mức cho phép", offset)); return; }
   entry = RoundPrice(entry + offset);
   sl = RoundPrice(sl + offset);
   tp = RoundPrice(tp + offset);
   double market = buy ? tick.ask : tick.bid;
   double price = pending ? entry : market;
   if((buy && (sl >= price || tp <= price)) || (!buy && (sl <= price || tp >= price)))
     { Report(id, "rejected", "Giá đã vượt qua SL hoặc TP"); return; }
   if(!pending && MathAbs(market - entry) > MathAbs(entry - sl) * 0.5)
     { Report(id, "rejected", "Giá đã chạy quá xa điểm vào"); return; }
   if(pending && ((buy && entry >= tick.ask) || (!buy && entry <= tick.bid)))
     { Report(id, "rejected", "Giá đã tới vùng vào, lệnh chờ không còn đặt được"); return; }

   // khối lượng theo rủi ro, tính bằng thông số thật của sàn
   double lossPerLot = 0;
   if(!OrderCalcProfit(buy ? ORDER_TYPE_BUY : ORDER_TYPE_SELL, g_symbol, 1.0, price, sl, lossPerLot))
     { Report(id, "rejected", "Không tính được rủi ro"); return; }
   lossPerLot = MathAbs(lossPerLot);
   double step = SymbolInfoDouble(g_symbol, SYMBOL_VOLUME_STEP);
   double minLot = SymbolInfoDouble(g_symbol, SYMBOL_VOLUME_MIN);
   double lot = lossPerLot > 0 ? MathFloor(AccountInfoDouble(ACCOUNT_EQUITY) * risk / 100.0 / lossPerLot / step + 1e-9) * step : 0;
   lot = MathMin(lot, MathMin(MaxLot, SymbolInfoDouble(g_symbol, SYMBOL_VOLUME_MAX)));
   lot = NormalizeDouble(lot, 2);
   if(lot < minLot)                            { Report(id, "rejected", "Rủi ro cho phép nhỏ hơn lot tối thiểu của sàn"); return; }

   if(ConfirmOnTerminal)
     {
      string ask = StringFormat("Đặt lệnh %s %s %.2f lot?\nVào %.2f  SL %.2f  TP %.2f", buy ? "MUA" : "BÁN", g_symbol, lot, price, sl, tp);
      if(MessageBox(ask, "X Capital", MB_YESNO | MB_ICONQUESTION) != IDYES)
        { Report(id, "cancelled", "Người dùng từ chối trên MT5"); return; }
      if((long)TimeGMT() >= expires)           { Report(id, "expired", "Hết hạn khi chờ xác nhận"); return; }
     }

   string comment = "XC:" + id;
   bool ok;
   if(pending)
     {
      // hạn lệnh chờ do EA tự huỷ (không phải sàn nào cũng nhận hạn riêng)
      ok = buy ? trade.BuyLimit(lot, entry, g_symbol, sl, tp, ORDER_TIME_GTC, 0, comment)
               : trade.SellLimit(lot, entry, g_symbol, sl, tp, ORDER_TIME_GTC, 0, comment);
     }
   else
      ok = buy ? trade.Buy(lot, g_symbol, 0, sl, tp, comment) : trade.Sell(lot, g_symbol, 0, sl, tp, comment);

   uint ret = trade.ResultRetcode();
   if(!ok || (ret != TRADE_RETCODE_DONE && ret != TRADE_RETCODE_PLACED))
     { Report(id, "failed", "Sàn từ chối: " + trade.ResultRetcodeDescription()); return; }
   CountOrder();
   if(pending)
      GlobalVariableSet("XE_" + IntegerToString((long)trade.ResultOrder()), (double)expires);
   Report(id, pending ? "placed" : "filled", "", trade.ResultOrder(), lot, price, sl, tp);
  }

// Huỷ lệnh chờ của EA khi hết hạn hoặc khi bấm dừng khẩn cấp (không tự đóng vị thế đã khớp).
void CancelPending()
  {
   for(int i = OrdersTotal() - 1; i >= 0; i--)
     {
      ulong ticket = OrderGetTicket(i);
      if(ticket == 0 || OrderGetInteger(ORDER_MAGIC) != MAGIC)
         continue;
      string name = "XE_" + IntegerToString((long)ticket);
      bool expired = GlobalVariableCheck(name) && (double)TimeGMT() >= GlobalVariableGet(name);
      if(!expired && !g_stopped)
         continue;
      string comment = OrderGetString(ORDER_COMMENT);
      if(trade.OrderDelete(ticket) && StringFind(comment, "XC:") == 0)
         Report(StringSubstr(comment, 3), g_stopped ? "cancelled" : "expired", g_stopped ? "Dừng khẩn cấp" : "Hết hạn chờ khớp", ticket);
     }
  }

//------------------------------------------------------------------ hỏi máy chủ
string Candles()
  {
   MqlRates r[];
   int n = CopyRates(g_symbol, PERIOD_M5, 0, 150, r);
   long shift = (long)TimeTradeServer() - (long)TimeGMT();
   string out = "[";
   for(int i = 0; i < n; i++)
      out += StringFormat("%s[%I64d,%.3f,%.3f,%.3f,%.3f]", i ? "," : "", (long)r[i].time - shift, r[i].open, r[i].high, r[i].low, r[i].close);
   return out + "]";
  }

void Poll()
  {
   MqlTick tick;
   SymbolInfoTick(g_symbol, tick);
   double tickSize = SymbolInfoDouble(g_symbol, SYMBOL_TRADE_TICK_SIZE);
   double valuePerPrice = tickSize > 0 ? SymbolInfoDouble(g_symbol, SYMBOL_TRADE_TICK_VALUE) / tickSize : 0;
   bool allowed = MQLInfoInteger(MQL_TRADE_ALLOWED) && TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) && AccountInfoInteger(ACCOUNT_TRADE_EXPERT);
   string json = StringFormat("{\"account\":\"%I64d\",\"server\":\"%s\",\"broker\":\"%s\",\"name\":\"%s\",\"currency\":\"%s\",\"symbol\":\"%s\",",
                              AccountInfoInteger(ACCOUNT_LOGIN), Esc(AccountInfoString(ACCOUNT_SERVER)), Esc(AccountInfoString(ACCOUNT_COMPANY)),
                              Esc(AccountInfoString(ACCOUNT_NAME)), Esc(AccountInfoString(ACCOUNT_CURRENCY)), Esc(g_symbol));
   json += StringFormat("\"demo\":%s,\"autoTrading\":%s,\"balance\":%.2f,\"equity\":%.2f,\"bid\":%.3f,\"ask\":%.3f,",
                        IsDemo() ? "true" : "false", allowed ? "true" : "false",
                        AccountInfoDouble(ACCOUNT_BALANCE), AccountInfoDouble(ACCOUNT_EQUITY), tick.bid, tick.ask);
   json += StringFormat("\"valuePerPrice\":%.5f,\"minLot\":%.2f,\"lotStep\":%.2f,\"maxLot\":%.2f",
                        valuePerPrice, SymbolInfoDouble(g_symbol, SYMBOL_VOLUME_MIN), SymbolInfoDouble(g_symbol, SYMBOL_VOLUME_STEP),
                        MathMin(MaxLot, SymbolInfoDouble(g_symbol, SYMBOL_VOLUME_MAX)));
   if(g_polls % 5 == 0)
      json += ",\"candles\":" + Candles();
   json += "}";
   g_polls++;

   string reply;
   int code = Http("/api/ea/poll", json, reply);
   if(code == 401)
     {
      Comment("X Capital: kết nối đã bị thu hồi. Xoá tệp ", KeyFile(), " rồi ghép lại.");
      EventKillTimer();
      return;
     }
   if(code != 200)
     {
      Comment("X Capital: chưa liên lạc được máy chủ (", code, ")");
      return;
     }
   g_stopped = Value(reply, "stop") == "1";
   Comment("X Capital: đã kết nối ", g_symbol, g_stopped ? " · ĐANG DỪNG KHẨN CẤP" : "", Value(reply, "active") == "0" ? " · đang chờ kích hoạt" : "");
   CancelPending();
   string lines[];
   int n = StringSplit(reply, '\n', lines);
   for(int i = 0; i < n; i++)
      if(StringFind(lines[i], "order;") == 0)
         Execute(lines[i]);
  }

//------------------------------------------------------------------ vòng đời
int OnInit()
  {
   if(!IsDemo())
     {
      Alert("X Capital: bản này CHỈ chạy trên tài khoản DEMO.");
      return INIT_FAILED;
     }
   g_symbol = FindSymbol();
   if(g_symbol == "")
     {
      Alert("X Capital: không tìm thấy mã vàng, hãy nhập vào ô TradeSymbol.");
      return INIT_FAILED;
     }
   trade.SetExpertMagicNumber(MAGIC);
   trade.SetTypeFillingBySymbol(g_symbol);
   trade.SetDeviationInPoints(50);
   if(!LoadKey() && !Pair())
      return INIT_FAILED;
   EventSetTimer(MathMax(2, PollSeconds));
   Poll();
   return INIT_SUCCEEDED;
  }

void OnDeinit(const int reason)
  {
   EventKillTimer();
   Comment("");
  }

void OnTimer() { Poll(); }

// Báo lên web khi lệnh chờ khớp hoặc vị thế đóng (TP, SL, đóng tay).
void OnTradeTransaction(const MqlTradeTransaction &t, const MqlTradeRequest &request, const MqlTradeResult &result)
  {
   if(t.type != TRADE_TRANSACTION_DEAL_ADD || !HistoryDealSelect(t.deal) || HistoryDealGetInteger(t.deal, DEAL_MAGIC) != MAGIC)
      return;
   long entryType = HistoryDealGetInteger(t.deal, DEAL_ENTRY);
   long reason = HistoryDealGetInteger(t.deal, DEAL_REASON);
   double price = HistoryDealGetDouble(t.deal, DEAL_PRICE);
   double lot = HistoryDealGetDouble(t.deal, DEAL_VOLUME);
   long position = HistoryDealGetInteger(t.deal, DEAL_POSITION_ID);
   if(!HistorySelectByPosition(position))
      return;
   string id = "";
   for(int i = 0; i < HistoryDealsTotal(); i++)
     {
      string comment = HistoryDealGetString(HistoryDealGetTicket(i), DEAL_COMMENT);
      if(StringFind(comment, "XC:") == 0)
        { id = StringSubstr(comment, 3); break; }
     }
   if(id == "")
      return;
   if(entryType == DEAL_ENTRY_IN)
      Report(id, "filled", "", (ulong)position, lot, price);
   else if(entryType == DEAL_ENTRY_OUT)
      Report(id, reason == DEAL_REASON_TP ? "closed_tp" : reason == DEAL_REASON_SL ? "closed_sl" : "closed", "", (ulong)position, lot, price);
  }
//+------------------------------------------------------------------+
