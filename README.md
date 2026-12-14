# 揪團排時間

把連結貼到群組，每個人放進自己的時間，自動排出「最少人要調整」的時段。不用註冊、不用裝 app、沒有自己的伺服器。

## 怎麼用

1. 打開網頁，填要約什麼、日期範圍、每天時段、要多久，按「建立並取得連結」。
2. 把邀請連結貼到群組。
3. 每個人點開連結，放進自己的時間，按「送出我的時間」。行程有變，改完再送一次。
4. 「推薦時段」會先排全員可以的，再排只需要少數人喬一下的。發起人選一個按「定案」，大家就能一鍵加進行事曆。

放進時間的四種方式：

| 方式 | 說明 |
|---|---|
| 直接在格子上塗 | 最快，手機可以用手指拖 |
| 匯入 .ics 檔 | Google 日曆、Apple 行事曆、Outlook 都能匯出 |
| iPhone 捷徑 | 一鍵把接下來 45 天的行程複製起來，回網頁貼上（見下方） |
| 接 Google 日曆 | 需要先設定 Google 用戶端 ID（見下方），沒設定時按鈕不會出現 |

匯入的行程一律先進「加入前先確認」：每一類行程可以設成「不行」「可以喬」「不算」，按下加入才生效。

## 隱私

- 行事曆只在自己的裝置上讀取，**行程名稱不會離開裝置**。
- 送出的只有每個時段的「可以／可以喬／不行」。選「只分享能不能來」時，「可以喬」也會顯示成不行。
- 送出前先用連結裡的密鑰加密（AES-256-GCM）。存放資料的站台只看得到亂碼。
- **有邀請連結的人就能看到大家的空檔**，所以連結只傳給要一起約的人。
- 只有發起人的裝置能改設定、定案。換裝置時用「揪團設定 → 複製管理連結」。

## 資料放在哪裡

加密後的資料放在幾個公開的 [Nostr](https://github.com/nostr-protocol/nips) 中繼站（清單在 `config.js`），同時寫入多站，任一站還在就讀得到。每個人的裝置也會留一份，打開網頁時會自動把缺的站補齊。

已知限制：

- 這些站台是別人免費提供的，不保證保存多久。短期約時間夠用，不適合當長期紀錄。
- 有些學校或公司網路會擋 WebSocket，連不上時換行動網路。
- 清掉瀏覽器資料、或用無痕模式，下次打開會被當成另一個人（發起人會失去管理權，除非留著管理連結）。
- 在 LINE 內建瀏覽器裡填的資料，和 Safari／Chrome 裡的不互通。邀請連結已經帶 `openExternalBrowser=1`，LINE 會自動改用外部瀏覽器開。
- 格子上的時間是發起人裝置的時區。不同時區的人會看到提醒，但不會自動換算。

## 設定（`config.js`）

### Google 日曆（選用）

沒有設定時「接 Google 日曆」按鈕不會出現，其他功能照常。

1. 到 [Google Cloud Console](https://console.cloud.google.com/) 建一個專案，啟用 **Google Calendar API**。
2. **OAuth 同意畫面**：類型選 External，狀態維持 Testing。Data Access 加入兩個 scope：
   - `https://www.googleapis.com/auth/calendar.events.readonly`
   - `https://www.googleapis.com/auth/calendar.calendarlist.readonly`
3. **Test users** 加入每個要用的人的 Gmail（Testing 狀態最多 100 人）。
4. **Credentials → 建立 OAuth 用戶端 ID**：類型選 Web application；Authorized JavaScript origins 填網站的網域（例如 `https://你的帳號.github.io`，不加路徑）。不需要 redirect URI，也不需要 client secret。
5. 把用戶端 ID 填進 `config.js` 的 `GOOGLE_CLIENT_ID`。用戶端 ID 可以公開。

使用者登入時會看到「Google 尚未驗證這個應用程式」，按繼續即可。網頁讀完行程就撤銷授權。要開放給不特定的人用，需要通過 Google 的審查。

### iPhone 捷徑（選用）

Apple 沒有讓網頁授權讀取行事曆的方式，所以用 iPhone 內建的「捷徑」。做一次、分享連結，其他人按一下就能加入：

1. 「捷徑」app →「＋」，名稱取作 `揪團讀行事曆`。
2. 加入「尋找行事曆行程」，條件：開始日期 → 位於接下來的 → 45 天。
3. 加入「重複每一個」（對象是上一步的行事曆行程）。
4. 在重複裡面加入「文字」，內容是「重複項目」的五個屬性，用直線隔開：`開始日期|結束日期|標題|為整日|行事曆`
5. 在「結束重複」後面加入「合併文字」，分隔選換行。
6. 加入「拷貝至剪貼板」。
7. 分享 →「拷貝 iCloud 連結」，把連結填進 `config.js` 的 `SHORTCUT_URL`。

iPhone 行事曆裡同步的 Google、學校帳號也會一起讀到，所以 iPhone 使用者不設定 Google 也可以。

### 中繼站

`RELAYS` 是存放加密資料的站台清單。改清單後，舊揪團要有人用新清單打開一次才會搬過去。

## 自己架一份

這是純靜態網頁。把整個資料夾放到任何靜態主機（GitHub Pages、Cloudflare Pages、Netlify）即可。本機測試：

```sh
python3 -m http.server 8000
# 打開 http://localhost:8000
```

## 檔案

| 檔案 | 內容 |
|---|---|
| `index.html` | 畫面與樣式 |
| `config.js` | 部署設定 |
| `js/logic.js` | 行事曆解析（.ics、重複規則、時區）、捷徑文字解析 |
| `js/sync.js` | 連結金鑰、加解密、中繼站收送 |
| `js/app.js` | 畫面、推薦排序、狀態 |
| `vendor/nostr.bundle.js` | [nostr-tools](https://github.com/nbd-wtf/nostr-tools) 2.10.4（簽章與驗章） |

## 還沒驗證的事

- Google 授權流程還沒有用真的用戶端 ID 跑過。
- iPhone 捷徑的步驟還沒有在實機上確認（動作名稱可能因 iOS 版本略有不同）。
- 中繼站保存超過幾天的情況還沒有實測。
