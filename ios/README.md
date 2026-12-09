# AI File Studio for iOS

PC版 AI File Studio の LAN API に接続する SwiftUI アプリです。
iPhone/iPad から PC のフォルダを閲覧し、PC 側の AI で検索・整理案の作成、**承認して実行** まで行えます。

> Electron は iOS では動作しないため、iOS 版は別アプリ（SwiftUI）です。
> ファイルの実体・AIモデル・インデックスはすべて PC 側にあり、iPhone は HTTP API 経由で操作します。
> iOS はアプリから任意のフォルダを直接読めないため、PC 側で許可されたフォルダだけが対象です。

## 必要なもの

- macOS + Xcode 15 以降（iOS 17 SDK）
- XcodeGen（`brew install xcodegen`）
- iPhone と PC が同じ Wi-Fi に接続していること
- PC 側で AI File Studio が起動していること

## ビルド

```bash
cd ios
xcodegen generate
open AIFileStudio.xcodeproj
```

Xcode で Team（Apple ID）を設定し、接続した iPhone またはシミュレータで実行します。
`project.yml` を変更した場合は `xcodegen generate` を再実行してください。

## TestFlight で配布する

Apple Developer Program と Mac が必要です。手順・クラウド Mac での代替・つまずきポイントは
[TESTFLIGHT.md](TESTFLIGHT.md) にまとめてあります。

Mac が無い場合は [SIDELOAD.md](SIDELOAD.md) を参照してください。無料の Apple ID で 7 日ごとに再署名して iPhone に入れる方法です。

アプリアイコン（`AIFileStudio/Assets.xcassets/AppIcon.appiconset/icon-1024.png`）は
リポジトリ直下で `node ios/tools/make-icon.mjs` で再生成できます。

## PC 側の設定

1. AI File Studio → 設定 →「iOSアプリ」
2. 「iOSアプリ用のLAN APIを有効にする」をオン
3. 表示された **接続先URL** と **トークン** を iOS アプリの初回画面に入力
4. Windows ファイアウォールの確認が出たら「プライベートネットワーク」で許可

ポートは既定で `47831` です。トークンは「再生成」でいつでも変更できます（変更後は iPhone 側も更新）。

## 画面

| タブ | 内容 |
| --- | --- |
| ブラウズ | 許可フォルダ／ワークスペースからフォルダをたどり、一覧とサムネイルを表示 |
| AI検索 | 自然言語でPCのインデックスを検索（PC側のAIが解釈） |
| AI整理 | フォルダと指示を選び、整理案を生成 → 操作ごとに選択 → 承認して実行 |
| 設定 | サーバーURL・トークン・再接続・切断 |

AI整理は実行前に確認ダイアログを出し、押すまでファイルを変更しません。実行結果はPC側の操作履歴にも記録されます。

## LAN API

`Authorization: Bearer <token>`（または `X-AIFS-Token`）が必要です。
パスは PC 側の「操作を許可するフォルダ」内に限定されます。

| Method | Path | 内容 |
| --- | --- | --- |
| GET | `/api/health` | 接続確認・バージョン・許可フォルダ |
| GET | `/api/roots` | 許可フォルダ・ワークスペース |
| GET | `/api/list?path=&offset=&limit=` | フォルダ一覧 |
| GET | `/api/thumb?path=&px=` | サムネイル JPEG |
| POST | `/api/ai/search` | `{ "query": "..." }` |
| POST | `/api/ai/propose` | `{ "root": "...", "instruction": "..." }` |
| POST | `/api/ops/execute` | `{ "root": "...", "operations": [...] }` |

## 制限

- このリポジトリの開発環境は Windows のため、**iOS アプリのビルド・実機確認は未実施**です。
- 動画・PDF のプレビューやファイルのアップロードは未対応（閲覧・AI検索・AI整理の承認実行まで）。
- PC のスリープ中・アプリ終了中は接続できません。
