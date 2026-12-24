# AI File Studio for iOS

iPhone/iPad の中のファイルを閲覧・検索・整理できる SwiftUI アプリです。
PC がなくても iPhone だけで使えます。PC版 AI File Studio の LAN API に接続するモードもあります。

## 使い方（iPhone だけ）

- 起動すると「この iPhone だけ」モードで開きます。
- 「ファイル」アプリの「このiPhone内 → AI File Studio」にファイルを入れるか、設定 →「フォルダを追加」で「ファイル」アプリ内のフォルダ（iCloud Drive など）を追加します。
- ブラウズ：追加したフォルダの一覧とサムネイルを表示
- AI検索：ファイル名・種類・日付（今日／昨日／先週／今週／今月／先月／今年 など）で検索。AIモデルは使わず iPhone 内のルールで判定します
- AI整理：指示から「種類ごと」「拡張子ごと」「年月ごと」のルールを選んで整理案を作り、承認して実行します。AIモデルは使わず iPhone 内のルールで判定します
- 実行後の取り消しはできません。大事なファイルは先にバックアップしてください

## PC に接続して使う

設定 →「PCに接続する」で切り替えます。PC版 AI File Studio の LAN API に接続するモードです。
iPhone/iPad から PC のフォルダを閲覧し、PC 側の AI で検索・整理案の作成、**承認して実行** まで行えます。

> Electron は iOS では動作しないため、iOS 版は別アプリ（SwiftUI）です。
> PC モードではファイルの実体・AIモデル・インデックスはすべて PC 側にあり、iPhone は HTTP API 経由で操作します。
> iOS はアプリから任意のフォルダを直接読めないため、PC モードでは PC 側で許可されたフォルダだけが対象です。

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
| ブラウズ | 許可フォルダ／ワークスペースからフォルダをたどり、一覧とサムネイルを表示。ファイルをタップすると Quick Look で開く |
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
| GET | `/api/file?path=` | ファイル本体（iOS のプレビュー用） |
| POST | `/api/ai/search` | `{ "query": "..." }` |
| POST | `/api/ai/propose` | `{ "root": "...", "instruction": "..." }` |
| POST | `/api/ops/execute` | `{ "root": "...", "operations": [...] }` |

## 制限

- このリポジトリの開発環境は Windows のため、**iOS アプリの実機確認は未実施**です（ビルドは GitHub Actions の macOS ランナーで確認）。
- PC モードでファイルをタップすると、ファイル本体をダウンロードして Quick Look でプレビューします（大きな動画は時間がかかります）。ファイルのアップロードは未対応です。
- ローカルモードでは AI モデルを使いません。検索・整理は名前・種類・日付のルールです。
- ローカルモードの整理実行後の取り消しはできません。
- PC モードでは PC のスリープ中・アプリ終了中は接続できません。
