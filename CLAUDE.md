# CLAUDE.md - VBC Stats Project Guide

このファイルはAIアシスタント（Claude）がこのコードベースを効果的に理解・操作するためのガイドです。

## プロジェクト概要

**VBC Stats** は VirBiCoin（VBC）ネットワークのリアルタイム統計ダッシュボードです。

### 技術スタック

- **フロントエンド**: React 19 + Vite 8（SPA）, TypeScript 6
- **スタイリング**: Tailwind CSS 4（`@tailwindcss/postcss`）
- **チャート**: Recharts
- **マップ**: Leaflet, React-Leaflet
- **リアルタイム通信**: Primus 8 (WebSocket)
- **バックエンド**: Express 5, Node.js 24+（`geoip-lite` 2 が Node 24 以上を要求する。本番は 24.22）
- **地理情報**: Cloudflare の位置ヘッダー（Managed Transform「Add visitor location headers」）＋ geoip-lite（予備）
- **Lint**: ESLint 10（`@eslint-react` + `typescript-eslint`）
- **ビルド/開発**: Vite 8（`@vitejs/plugin-react`）。開発時は server.ts が Vite を middleware mode で内包
- **ランタイム**: tsx（server.ts を TypeScript のまま実行）

## プロジェクト構造

```
vbc-stats/
├── index.html                  # Vite エントリ HTML（metadata・フォント・#root）
├── src/                        # フロントエンドソース（SPA）
│   ├── main.tsx                # エントリポイント（createRoot）
│   ├── App.tsx                 # ルート（Header + Dashboard + Footer）
│   ├── latency.ts              # Page Latency の表示値（直近 6 回の中央値。小さな揺れでは動かない）
│   ├── Dashboard.tsx           # メインダッシュボード（旧 app/page.tsx）
│   ├── index.css               # グローバルスタイル（Tailwind）
│   ├── components/             # 再利用可能UIコンポーネント
│   │   ├── Charts.tsx          # チャートグリッド（Recharts、Map を lazy ロード）
│   │   ├── HalvingCountdown.tsx # ブロック報酬削減カウントダウン
│   │   ├── Nodes.tsx           # ノードテーブル
│   │   ├── Map.tsx             # Leafletマップコンポーネント
│   │   ├── MinerBlocks.tsx     # マイナーブロック表示
│   │   ├── header.tsx          # ヘッダー
│   │   └── footer.tsx          # フッター
│   ├── types/                  # TypeScript型定義
│   │   ├── server.d.ts         # Primus等のambient型宣言
│   │   └── stats.ts            # 統計データ型定義
│   └── vite-env.d.ts           # Vite クライアント型参照
├── lib/                        # サーバーサイドライブラリ（TypeScript）
│   ├── express.ts              # Expressアプリ設定（/geoip 配線）
│   ├── collection.ts           # ノードコレクション管理
│   ├── geo.ts                  # Cloudflare の位置ヘッダーからノードの位置を読む
│   ├── routes/
│   │   └── geoip.ts            # GeoIP APIハンドラ（Express）
│   └── utils/
│       └── config.ts           # サーバー設定（banned/reserved）
├── server.ts                   # 統合サーバー（Express + Vite/static + Primus）
├── test/
│   ├── server.test.ts          # server.ts を起動して /api と /primus で確かめる（npm test）
│   ├── geo.test.ts             # lib/geo.ts（位置ヘッダーの読み取り）
│   ├── collection.test.ts      # lib/collection.ts（切れたノードを外すまでの時間）
│   └── latency.test.ts         # src/latency.ts（Page Latency の表示値）
├── vite.config.ts              # Vite 設定（client build → dist/、@ エイリアス）
├── public/                     # 静的ファイル
├── tsconfig.json               # 型チェック設定（src + server.ts + lib、paths: @/* → ./src/*）
└── Dockerfile                  # 本番Dockerイメージ
```

## 開発コマンド

```bash
# 開発サーバー起動（server.ts が Vite を middleware mode で内包し、WebSocketと単一ポートで統合）
npm run dev

# 本番ビルド
npm run build

# 本番サーバー起動
npm run start

# リント & フォーマット確認 & 型チェック
npm run check

# コードフォーマット
npm run format

# 型チェックのみ
npm run typecheck

# テスト（server.ts を起動して WebSocket で確かめる）
npm test
```

### Git フック（pre-push）

`npm install` 時に `prepare` スクリプトが `core.hooksPath` を `.githooks` に設定します。`git push` の前に [.githooks/pre-push](.githooks/pre-push) が自動で `npm run check` と `npm test` を実行し、失敗すると push が中止されます（CI と同じチェック。CI はそのあと `npm run build` も流す。2026-12-08 から）。

```bash
# 失敗時の自動修正
npm run lint:fix && npm run format

# 緊急時のみスキップ（非推奨）
git push --no-verify
```

## 環境変数

`.env`ファイルで設定（`.gitignore`に含まれています）：

```env
PORT=5000              # 統合サーバーポート（Vite/static + WebSocket）
WS_SECRET=xxx          # WebSocket認証シークレット（複数可：xxx|yyy|zzz）
VITE_WS_URL=           # クライアント用WebSocket URL（省略時は同一オリジン、Viteがバンドルに露出）
VITE_CARTO_API_KEY=    # 任意。CARTO ベースマップの API キー（未設定なら Esri のキー不要タイル。ビルド時に埋め込み）
```

## 重要な実装パターン

### 1. 統合サーバーアーキテクチャ

開発時は `server.ts` が単一ポートでクライアント配信（Vite middleware）と Primus WebSocket を同時に提供。本番はフロント（`dist/`）を Nginx が静的配信し、下記の WebSocket と geoip のみ server.ts へリバースプロキシする（フロント/バック分離の SSG 構成、[deploy/nginx.conf.example](deploy/nginx.conf.example)）：

- `/primus` - クライアント（ブラウザ）向けWebSocket
- `/external` - 外部サービス向けWebSocket
- `/api` - ノード（マイナー）からのデータ受信WebSocket
- `/geoip` - GeoIPルックアップ（Express、`lib/routes/geoip.ts`）。Primusが`/api`を占有するため`/api`配下に置けない
- その他全て（`/`） - 開発時は Vite middleware（HMR）。本番は Nginx が `dist/` を静的配信＋SPAフォールバック（server.ts は本番で静的配信しない）

開発時の HMR WebSocket は同じ http サーバーを共有（`hmr: { server }`）し、Primus の各エンドポイントと共存する。

### 2. eth-netstats-client (geth) 互換性

geth/gvbcノードからのデータ通信プロトコル：

**Latency計測フロー:**

1. クライアント → サーバー: `node-ping` with `{id, clientTime}`
2. サーバー → クライアント: `node-pong` with `{clientTime, serverTime}`
3. クライアント → サーバー: `latency` with `{id, latency}` (RTT計算結果、文字列)

**Blockデータ:**

- gethは`difficulty`と`totalDiff`を**文字列**として送信
- `totalDiff`フィールドを`totalDifficulty`にマッピング
- 受信時に`parseInt()`で数値に変換

### 3. 数値の型安全性

`toFixed()`などのメソッド呼び出し前に必ず型チェックを行う：

```typescript
// ✅ 正しい
if (typeof value === 'number' && !isNaN(value)) {
  return value.toFixed(2);
}
return 'N/A';

// ❌ 危険
return value.toFixed(2); // valueがundefinedや文字列の場合エラー
```

### 4. ResponsiveContainerの使用

Rechartsの`ResponsiveContainer`には必ず`minWidth`と`minHeight`を指定：

```tsx
<ResponsiveContainer width="100%" height="100%" minWidth={100} minHeight={100}>
  <LineChart data={data}>...</LineChart>
</ResponsiveContainer>
```

### 5. リアルタイムデータの安定化

ブロック更新時のUI点滅を防ぐため、`stable*`状態変数パターンを使用：

```typescript
const [stableValue, setStableValue] = useState<number | null>(null);

useEffect(() => {
  if (newValue !== null && typeof newValue === 'number') {
    setStableValue(newValue);
  }
}, [newValue]);
```

### 6. パスエイリアス

- `tsconfig.json`: `"@/*": ["./src/*"]` — `src/`ディレクトリからの解決
- Vite 側は `vite.config.ts` の `resolve.alias` で同じ `@` を解決（`fileURLToPath` で `./src` を指定）
- TypeScript 6.0では`baseUrl`は非推奨（使用しない）

### 7. ブロック報酬スケジュール（Halving Countdown）

`src/components/HalvingCountdown.tsx`の定数はgo-virbicoinのコンセンサス実装を反映している
（出典: `consensus/ethash/consensus.go`, `params/config.go`）：

- 初期報酬 8 VBC。ブロック 4,200,000 を起点に 2,100,000 ブロックごとに 1 VBC ずつ線形減少
  （二分割の半減ではない）。ブロック 16,800,000 以降は最低 1 VBC で固定
- 各削減ブロックにはフォーク名あり: Quiche / Miche / Rusk / Celestia / Mafuyu / Kipfel / Lumina
- 残り時間は、公開 RPC で測った直近 200,000 ブロック（約 1 か月）の平均ブロック時間で推定する。エクスプローラーと公式サイトのカウントダウンも同じ平均で、3 つが同じ日付を出す（2026-12-02 にそろえた。それまではエクスプローラーが設定の 13 秒、公式サイトが 100,000 ブロックの平均で、日付が最大 3 週間ずれていた）。このチェーンの履歴で 50 万ブロック先の到達時刻をいちばんよく当てた幅（平均の誤差 1.6 日、最大 6.1 日）。チェーンに目標のブロック時間はない（難易度調整は約 13 秒に落ち着き、アンクルが多いと長くなる。2026-11 は 15.7 秒）。測れるまでは時間を出さず、残りブロック数だけ出す（ダッシュボードの直近の平均や 12 秒で代用しない）
- カウントダウンの `key` にはブロック時間も入れる（測定が届いたら目標時刻を計算し直す。ブロック番号だけだと、次のブロックまで前の値の日付が残っていた）
- go-virbicoin側で報酬スケジュールが変更された場合はこのコンポーネントの定数も更新すること

### 8. 地図タイルプロバイダ（Map.tsx）

`src/components/Map.tsx` の `BASEMAP` 定数（タイル URL・Leaflet オプション・帰属表示 JSX）がベースマップを決める：

- 既定: Esri World Dark Gray Base（API キー不要、URL は `{z}/{y}/{x}` 順、全世界はズーム 10 まで）。
  Esri は mature support（データ更新なし）で 2029 年 12 月に廃止予定のため、それまでに再度差し替えが必要
- `VITE_CARTO_API_KEY` 設定時: CARTO Dark Matter（2026-09-25 以降キー必須、`?key=` で付与）。
  キーはクライアントバンドルに埋め込まれるため、CARTO ダッシュボードでサイト（ホスト名）制限を掛けること
- いずれの提供元も帰属表示が利用条件。Leaflet コンテナ（`minHeight: 400px`）はカード（`h-64`）より高く、下部が
  `overflow-hidden` で切れるため、Leaflet 標準の attribution control ではなく地図右下の React オーバーレイで表示している。
  このオーバーレイは削除しないこと

### 9. グラフ（Charts.tsx）は直近 40 ブロックの本物の値

2026-12-01 まで、6 つのグラフ（Block Time・Difficulty・Transactions・Block Propagation・Uncle Count・Gas Spending）はページを開いたときに `Math.random()` で作った値を描いていた（縦軸の範囲もその値に合わせて `[12.4, 13.6]` などと固定。Block Time の目盛りが長い小数のまま切れていたのはその名残）。サーバーの `getCharts()` は空のオブジェクトを送り、画面は `charts` を受け取って捨てていた。元の ethstats-server の履歴（History）が抜け落ちた状態だった。

- **グラフに作った値を描かない。** 値はサーバーの `Collection.chartHistory()`（`lib/collection.ts`）だけから: レポーターが送ったブロックをハッシュごとに覚え（直近 80 の高さ）、最新の高さ（そこを持つノードが最も多いブロック）から親ハッシュをたどって 40 ブロック。親がない高さは、その高さで最も多くのノードが持つブロックで補い、その高さにもなければそこで止める
- 送るもの（`ChartHistory`、古い順で各リストは 1 ブロック 1 要素）: 高さ、タイムスタンプ（秒）、ブロック時間（前のブロックとの差。先頭は null）、難易度、取引数、アンクル数、使ったガス、ガス上限、伝搬（そのブロックを持ったノードごとの「最初のノードからの遅れ」の平均、ms。遅れは `server.ts` が計算した `block.propagation`）。同じブロックを送り直したノード（再接続・まとめての報告）は最初の遅れのまま
- 送るのは、新しいブロック（重複でない）を受け取ってから 1 秒後に 1 回（全ノードの分をまとめる）と、ダッシュボードの接続時
- 画面は 6 つを 1 つの部品（`ChartCard`）で描く。縦軸は値に合わせて自動（数と時間は 0 から、0 ばかりでも 1 まで。難易度は値の範囲）、目盛りはグラフごとの書式で短く（ブロック時間は 15s、伝搬は 140ms / 2.9s、それ以外は `shortNumbers()` で 21K・15.085G。難易度のように幅の狭い値は、目盛りを見分けられる桁数まで出す。整数の数はそのまま）。下にはブロックの範囲（#始め … #終わり）。2 ブロック届くまでは「Waiting for blocks...」
- サーバーを再起動すると履歴は空から始まる（次のブロックから貯まる。40 ブロックで約 10 分）
- テスト: `test/server.test.ts`（2 つのレポーターのブロックから、高さ・ブロック時間・取引数・アンクル数・ガス・伝搬が届く）。見た目は、手元で `server.ts` を起動し、公開 RPC から取った本物のブロックを偽のレポーターで送って確かめた

### 10. ヘッダーの数値（`calculateStats()`）も本物の値か null

2026-12-01 まで、ヘッダーの数値の多くは作った値だった: ガス上限は固定の 8,000,000、最後のブロックからの秒数は乱数、アンクルは全ノードの最新ブロックのアンクルの合計、Active Nodes は全ノードの数（つながっていないノードも数えた）、難易度・ハッシュレート・ガス価格・平均ブロック時間は、値がないときに既定値（940 億・4.3 GH/s・1 Gniku・12 秒）を出していた。

- **ヘッダーにも作った値を出さない。** ブロックの数値（難易度・アンクル・ガス上限・最後のブロックからの秒数）は、グラフと同じ `Nodes.chartHistory()` の最新のブロック（チェーンの先端）から取る。ハッシュレートはその難易度 ÷ 平均ブロック時間。Active Nodes は `stats.active === true` のノードの数
- サーバーがまだ持っていない値は null で送り、画面は「--」と出す（`formatStatValue()` は null も「値なし」として扱う。`Number(null)` の 0 を出さない）
- テスト: `test/server.test.ts`（先端のブロックのガス上限・難易度・アンクル数、つながっていないノードを数えない）

### 11. ノードの位置は Cloudflare の位置ヘッダー（geoip-lite は予備）

2026-12-02 まで、地図の位置は geoip-lite（同梱の GeoLite2）だけで決めていた。報告役の多くは Cloudflare を IPv6 で通ってくる。GeoLite2 はホスティングの IPv6 の多くを国単位でしか知らず、大阪の 2 台を日本の既定の点（東京）に、アムステルダムの 1 台を香港に置いていた。

- 報告役は Cloudflare を通ってくるので、ゾーンの Managed Transform「Add visitor location headers」をオンにすると、ログイン（WebSocket の upgrade）のリクエストに Cloudflare が判定した位置が付く（`cf-ipcity`・`cf-region`・`cf-ipcountry`・`cf-iplatitude`・`cf-iplongitude`・`cf-timezone` など）。`lib/geo.ts` の `fromCloudflareHeaders()` がそれを読み、`setGeo()`（server.ts）は運営者の上書き（`geo-overrides.json`）の次、geoip-lite より先に使う。ヘッダーのない接続（直接の接続、Transform がオフ）は今までどおり geoip-lite
- 外への問い合わせはしない（回数・規約・鍵の心配がない）。位置は接続ごとに付くので、報告役が入り直すたびに Cloudflare の最新の判定になる
- ヘッダーは `cf-connecting-ip` と同じく、Cloudflare を通らずに直接つないだ相手なら偽れる。ただし使うのは認証を通った報告役だけで、ずれるのはその報告役自身の位置だけ
- Node はヘッダーのバイトを Latin-1 として読むので、UTF-8 の都市名（Malmö など）は読み直す
- 先に試した ipinfo.io（`https://ipinfo.io/<ip>/json`、2026-12-02 に 62363cd で本番に入れた）はやめた。トークンなしの API は「旧サービス」で上限の記載がなく、規約は他人に提供するサービスでの利用に商用ライセンスを求めると読める（無料の Lite は国単位だけ）。また、カリフォルニアにあるノードの IPv6 をアイダホとしていた
- 画面は、ブロックのたびの一斉送信（`action: 'block'`、全ノードと位置）と `init` で、サーバーの位置を優先する（`addCoordinatesToNodes()`）。以前は一度覚えた座標を使い続けていたので、開いたままの画面ではノードが動かなかった
- 毎秒の一斉送信（`setInterval` の `action: 'update'`）は `spark.readyState !== 1` で全部飛ばされていて、どの画面にも届いていない（Primus の OPEN は 3）。位置はブロックの一斉送信で届くので、そちらには頼らない
- テスト: `test/geo.test.ts`（ヘッダーの読み取り、欠けた値・範囲外、UTF-8 の都市名）と `test/server.test.ts`（位置ヘッダー付きでつないだ報告役が、その位置でフィードに載る。Node の WebSocket は `{ headers }` を第 2 引数に取れる）

### 12. 報告役が切れたノードは灰色で表示し、30 分で一覧から外す

2026-12-02 まで、サーバーは一度ログインしたノードを、再起動するまで一覧に残していた。一覧（`serializeNode()`）に `stats` を入れていなかったので、切れたノードも画面ではつながっているように見えた（`Nodes.tsx` は `stats.active` が false なら灰色にする作りだった）。ホストの役割やクライアントを替えるたびに、古い登録が残った。

- 一覧に `stats.active` を入れる（切れたノードは灰色）。報告役が切れてから 30 分（`NODE_GONE_AFTER_MS`）戻らないノードは、`Nodes.removeGone()` が 1 分ごとに一覧から外す。画面からは、次のブロックの一斉送信（全ノードの一覧）で消える。それまでにログインし直せば、そのまま残る（`add()` が `disconnectedAt` を消す）
- 30 分なのは、外の監視（vbc-monitor。中央値から約 6 分遅れたノードを、5 分おきの 2 回で異常にする）が先に「遅れ」を知らせ、消えたときに「消えました」と知らせられるようにするため。短くすると、止まった報告役が通知なしに消える
- 報告役は、新しい接続でログインしてから古い接続が閉じることがある。古い接続が閉じてもノードを「切れた」にしない（`markAway()` は、そのノードを持っている接続（`node.spark`）のときだけ印を付ける）
- テスト: `test/collection.test.ts`（外すまでの時間、ログインし直したら残る、最初に切れた時刻から数える）、`test/server.test.ts`（切れたら inactive、つなぎ直しは active のまま。持ち主の確認を外すと失敗することを確かめた）

### 13. Page Latency は直近 6 回の中央値で、小さな揺れでは動かさない

Page Latency は、サーバーがページに送る ping（`client-ping`）の往復の半分。2026-12-02 まで、ヘッダーは 1 回ごとの値をそのまま出していて、サーバーはブロックの一斉送信の直後にも ping を送っていた（ページがその大きなメッセージを処理している最中に測るので、接続ではなくページの処理待ちを測って値が跳ねた）。値をならすための `stablePageLatency` は、サーバーのヘッダーの数値に latency がなく、一度も値が入っていなかった。

- サーバーの ping は 10 秒ごとと、接続の 1 秒後だけ（ブロックの直後には送らない）
- ページは `nextPageLatency()`（`src/latency.ts`）で、直近 6 回（約 1 分）の中央値を出し、表示中の値から 3 ms か 1 割より大きく動いたときだけ表示を変える。1 回だけ遅い値（ページが忙しい、パケットの再送）では動かない
- テスト: `test/latency.test.ts`

### 14. 狭い画面でもページを横にスクロールさせない

2026-12-13 まで、640 px より狭い画面ではページが画面より広かった（320 px で 123 px、375 px で 70 px）。ヘッダーのリンクがラベル付きのまま、グラフが 4 列のまま（1 枚が最小幅 100 px を割って重なった）、フッターが 1 行のままだった。地図が狭いと、凡例がノード数の箱を覆っていた。

- ヘッダー: 640 px 未満はアイコンだけ（名前はホバーで出る）。Dashboard のリンクは出さない（ロゴが同じ所へ行く）
- グラフ: 電話は 1 列、タブレットは 2 列、1024 px から 4 列。地図はタブレットで 1 行を占める
- フッター: 折り返す。区切りの「|」は 1 行に収まる幅のときだけ出す。著作権表示は「VirBiCoin Foundation」（エクスプローラー・プール・RPC の案内・公式サイトと同じ名前）
- 地図: ノード数と凡例を 1 つの折り返す行に置く（狭いと凡例が下の行へ回る）
- ノードの表（16 列）: 幅ごとに見せる列を決める（`Nodes.tsx` の `COL`）。それまでは表の箱の中で横にスクロールし、1280 px でも Uptime が隠れていた
  - 640 px 未満: ピン・名前・最後のブロック
  - 640 px から: Latency・Peers・Block Time
  - 768 px から: Node Type
  - 1024 px から: Mining・Propagation・Uptime
  - 1280 px から: Pending・Block Hash・Avg Propagation
  - 1536 px から: Total Difficulty・Txs・Uncles（16 列すべて）
  - 隠した値は、名前のカードにすべて載せる。マウスは名前に重ねると開き、離れると閉じる。タッチはタップで開き、名前以外に触れるかスクロールすると閉じる
  - タップのあと、ブラウザは互換のマウスのイベントも送り、その中に直後の mouseleave がある。これで閉じないように、カードはポインターのイベントで `pointerType` を見て開け閉めする
- 確かめ方: ビルドしたページをブラウザで、320〜1920 px の 12 の幅で出す（`VITE_WS_URL=wss://stats.virbicoin.com` でビルドすると、公開のフィードの本物のノードが出る）。次を確かめる:
  - ページの `document.documentElement.scrollWidth` が画面の幅を超えない
  - 表の箱の `scrollWidth` が箱の幅を超えない
  - 名前のカードが画面の中に収まり、全部の項目がある
  - タッチの画面（`hasTouch`）では、タップで開き、スクロールとほかのタップで閉じる

## コードスタイルガイドライン

### TypeScript

- strict モード有効
- 関数の引数には明示的な型を指定
- オブジェクトの形状には `interface` を優先
- パスエイリアスを使用: `@/*` は `./src/*` にマップ

### Tailwind CSS

- ユーティリティクラスを JSX に直接記述
- 順序: レイアウト → サイズ → 余白 → 視覚 → インタラクティブ
- 関連するクラスはまとめて記述

### コンポーネントのパターン

```tsx
// 明示的な型を持つ関数コンポーネント
export default function ComponentName(): React.ReactNode {
  // 最初にフック
  // イベントハンドラ
  // レンダリング
}
```

### ESLint ルール

主に適用されるルール:

- React Hooks ルール（exhaustive-deps, rules-of-hooks）
- 未使用変数の禁止（アンダースコア例外: `_varName`）
- `@eslint-react` による React ベストプラクティス

## セキュリティ

### 確認済みの対策

1. **環境変数**: `.env*`ファイルは`.gitignore`に含まれ、シークレットはリポジトリに含まれない
2. **WS認証**: APIノード接続時にWS_SECRETで認証チェック
3. **入力検証**: GeoIP APIでIPアドレス形式をバリデーション（IPv4正規表現）
4. **プライベートIP除外**: プライベートIPアドレスはGeoIPルックアップから除外
5. **接続レート制限**: API接続数を制限（C_LIMIT=5/30秒）
6. **BAN機能**: `banned`リストでIPベースのブロック対応
7. **認証チェック**: 全てのAPIイベントハンドラで`spark.auth`を確認
8. **ダッシュボードに出すのは `serializeNode()` の形だけ**（2026-12-02）: それまでノード 1 台ごとの通知（`pending`・`update`・`inactive`）は保存しているノードをそのまま送っていて、報告役の共有シークレット（`secret`）・アドレス（`ip`）・接続 ID が、公開のフィード（`wss://stats.virbicoin.com/primus/`）を見る誰にでも届いていた。`info.ip` も全ノードの一覧に載っていた。今は、ログインの直後に `secret` を捨て、アドレスはサーバーの中（`node.ip`）だけに置き、通知は画面が読む項目だけ（`pending` は `{ id, pending }`、`update` は `{ id, stats }`、`inactive` は `{ id }`）。新しい通知を足すときも保存しているノードを送らない。テスト: `test/server.test.ts`（シークレットとアドレスがどの通知にも出ない。古いコードでは失敗することを確かめた）

9. **CORS ヘッダーを付けない**（2026-12-08）: それまで `lib/express.ts` が `cors()` で全オリジンに開いていて、どの Web ページからでも訪問者のブラウザーに `/geoip` を呼ばせられた。HTTP の経路を呼ぶブラウザーは同じオリジンのこのダッシュボードだけで（外の監視はサーバーからの取得で CORS と関係ない）、本文を読む経路もないので、`cors` と `body-parser`（と型定義）を依存ごと外した。WebSocket（Primus）は CORS と関係ない。テスト: `test/server.test.ts`（別のオリジンからの `/geoip` とプリフライトに `Access-Control-Allow-Origin` が付かない。古いコードでは `*` が付いて失敗することを確かめた）

### 既知の事項

1. **X-Forwarded-For**: プロキシ経由のIP取得時にスプーフィング可能性あり

## テスト

`npm test`（`node --import tsx --test test/*.test.ts`）。CI と pre-push フックでも `npm run check` の後に走る。

- `test/server.test.ts`: 空いているポートで本物の `server.ts` を起動し（`NODE_ENV=production`、`.env` は読まない）、
  ノードのレポーター（`/api`）とダッシュボード（`/primus`）として WebSocket でつなぐ。共有シークレットを持つ
  レポーターがブロックとピア数つきで `init` に載ること、`WS_SECRET` の `a|b` のどちらでも通ること、違う
  シークレットは切断されて載らず、送ってきたシークレットがログに出ないこと、ずっと先の偽の高さ（999,999,998）は
  捨てて次の本物のブロックは受け付けること、2 つのレポーターのブロックからグラフの履歴（`charts`）が作られることを
  確かめる。外部の監視もこの `init` で各ノードを見ている
- 画面の確認は手動: `npm run dev` で起動し、`http://localhost:5000` でノードとリアルタイムのデータが出ることを見る

## 重要な注意点

1. **コミット前に必ず `npm run check` を実行** - lint・format・型チェックが通ることを保証する（`git push` 時に pre-push フックでも自動実行される）
2. **`type: "module"`**: package.jsonに`"type": "module"`を指定しているため、ESM構文を使用

## トラブルシューティング

### よくある問題

1. **チャートが表示されない**: `ResponsiveContainer`の親要素に高さが設定されているか確認
2. **WebSocket接続エラー**: ブラウザと同一ポートで動作するため、通常は設定不要
3. **GeoIPデータなし**: `node_modules/geoip-lite/data` が存在するか確認（`npm run updatedb`で更新）。Cloudflare 経由なら位置は位置ヘッダーから取る（「11. ノードの位置」）。ログに `(Cloudflare)` の `Geo for` が出ないときは、ゾーンの Managed Transform「Add visitor location headers」がオンか確かめる
4. **Latencyが0ms**: gethは文字列でlatencyを送信するため型変換を確認
5. **Total Difficultyが表示されない**: gethは`totalDiff`フィールド名で文字列として送信
6. **マップでブロック番号が"0"**: `block !== undefined && block > 0`でフィルタリング
7. **ビルド成果物が古い**: `dist/`を削除して`npm run build`、ブラウザをハードリフレッシュ（Ctrl+Shift+R）
8. **地図タイルが「API KEY REQUIRED」になる**: CARTO の無料タイルは 2026-09-25 以降 API キー必須。既定の Esri タイルに戻すには `VITE_CARTO_API_KEY` を空にして再ビルド。CARTO を使う場合は有効なキーを設定して再ビルド（詳細は「8. 地図タイルプロバイダ」）

## コミット署名（GPG）

このリポジトリのコミットは GPG 署名が有効です（`commit.gpgsign`）。AI エージェントは
秘密情報であるパスフレーズを代理入力できないため、gpg-agent のキャッシュが切れていると
`git commit` が署名失敗で中断することがあります。

- 署名が切れているときは、ユーザーがターミナルで一度パスフレーズを入力してください
  （`git commit` の再実行、または `echo test | gpg --clearsign` を一度実行）。一度
  入力すれば gpg-agent がしばらくキャッシュします。
- `pinentry-curses`（ターミナル内に入力画面を描画する pinentry）を使う環境では、温める
  前に `export GPG_TTY=$(tty)` を実行してください。これを設定しないと pinentry が正しい
  tty を掴めず、表示が乱れたり中断時に幽霊プロセスが残ることがあります。また温める際は
  `gpg --clearsign` の出力を `>/dev/null` へ捨てないでください（pinentry が tty を奪えず
  幽霊化する原因になります）。
- パスフレーズは秘密情報です。AI エージェントへ渡したりディスクへ保存したりしないで
  ください。
- コミット失敗を未然に防ぎたい場合は、コミット前にキャッシュを温める pre-commit フック
  （署名キャッシュが切れていればパスフレーズ入力を促す）を利用する方法があります。

## ライセンス

GPL-3.0（フォーク元の goerli/ethstats-server から継承。LICENSE はその全文）。README と package.json も GPL-3.0（2026-11 までは MIT と書いていて食い違っていた）。

## 関連リポジトリ

VirBiCoin エコシステムは以下のリポジトリで構成されています:

| リポジトリ                   | 役割                                                                   | ローカルパス        | URL                                                                                |
| ---------------------------- | ---------------------------------------------------------------------- | ------------------- | ---------------------------------------------------------------------------------- |
| **virbicoin.com**            | 公式 Web サイト（メインサイト。private）                               | `../virbicoin.com`  | [github.com/virbicoin/virbicoin.com](https://github.com/virbicoin/virbicoin.com)   |
| **go-virbicoin**             | メインクライアント（Gvbc, Go 実装）                                    | `../go-virbicoin`   | [github.com/virbicoin/go-virbicoin](https://github.com/virbicoin/go-virbicoin)     |
| **open-virbicoin**           | Rust クライアント（Ovbc, OpenEthereum フォーク）                       | `../open-virbicoin` | [github.com/virbicoin/open-virbicoin](https://github.com/virbicoin/open-virbicoin) |
| **vbc-explorer**             | ブロックチェーンエクスプローラー（DEX・Launchpad・ブリッジ画面を含む） | `../vbc-explorer`   | [github.com/virbicoin/vbc-explorer](https://github.com/virbicoin/vbc-explorer)     |
| **vbc-stats** ← 本リポジトリ | ネットワーク統計ダッシュボード                                         | `../vbc-stats`      | [github.com/virbicoin/vbc-stats](https://github.com/virbicoin/vbc-stats)           |
| **vbc-stats-api**            | VBC Stats 用ノードレポーター（組み込みレポーターのない Ovbc 向け）     | `../vbc-stats-api`  | [github.com/virbicoin/vbc-stats-api](https://github.com/virbicoin/vbc-stats-api)   |
| **vbc-pool**                 | マイニングプール                                                       | `../vbc-pool`       | [github.com/virbicoin/vbc-pool](https://github.com/virbicoin/vbc-pool)             |
| **vbc-rpc**                  | RPC ノードステータスページ（公開 RPC・WebSocket の案内）               | `../vbc-rpc`        | [github.com/virbicoin/vbc-rpc](https://github.com/virbicoin/vbc-rpc)               |
| **vbc-hash**                 | Ethash アルゴリズム実装（C/Go バインディング）                         | `../vbc-hash`       | [github.com/virbicoin/vbc-hash](https://github.com/virbicoin/vbc-hash)             |

### 依存関係

- **go-virbicoin** と **open-virbicoin**: 同じ VirBiCoin ネットワーク（chainId 329）の 2 つのクライアント実装（Gvbc は Go、Ovbc は Rust）。報酬・フォークブロックなどコンセンサスに関わる変更は必ず両方に同時に入れる
- **vbc-explorer** → ノードの JSON-RPC（Gvbc / Ovbc）。内部取引の索引はノードのコールトレースを使う: Ovbc の `trace_transaction`（Parity 形式）か、Gvbc の `debug_traceTransaction` + `callTracer`（アーカイブノードと `debug` API が必要）。どちらのクライアントでも動く（本番の explorer は 2026-12 から Gvbc のアーカイブノードを読み、待機系は Ovbc を読む）
- **vbc-stats** ← Gvbc は組み込みの ethstats レポーター（`--ethstats`）で直接報告し、Ovbc は **vbc-stats-api** を介して報告する
- **vbc-pool** → ノードの JSON-RPC（Gvbc / Ovbc。本番は両方）から作業を取得し、ブロックの確定と支払いを行う。シェアの検証は `proxy/miner.go` の純 Go 実装で、vbc-hash には依存しない
- **vbc-rpc** → 各ノードの JSON-RPC（8329）に状態を問い合わせるだけ。公開 RPC（rpc.virbicoin.com）への POST は nginx がノードへ中継し、このアプリを通らない
- **vbc-hash**: このワークスペースのどのリポジトリも import していない（Gvbc は `consensus/ethash`、vbc-pool は `proxy/miner.go` の自前実装）
- **virbicoin.com**: 静的サイト（他リポジトリへのリンクのみ）
- 公開リポジトリなので、private のリポジトリはこの表に載せていない（virbicoin.com は公開 Web サイトのソースとして載せる）。公開 README からは virbicoin.com の GitHub ではなく Web サイト（https://www.virbicoin.com）にリンクする

## 関連リソース

- [Vite Documentation](https://vite.dev/)
- [Recharts Documentation](https://recharts.org/)
- [Primus Documentation](https://github.com/primus/primus)
- [Leaflet Documentation](https://leafletjs.com/)
- [eth-netstats-client (geth)](https://github.com/ethereum/go-ethereum/tree/master/cmd/geth)
