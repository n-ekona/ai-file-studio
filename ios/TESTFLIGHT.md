# TestFlight で配布する

このアプリは PC 版 AI File Studio の LAN API に接続するクライアントです。
TestFlight に載せるには **Apple Developer Program のメンバーシップ** と **Mac（Xcode）** が必須です。
Windows だけでは `.ipa` のビルド・アップロードができないため、下記のどれかで「Mac の時間」を用意します。

## 0. 何が必要か

| 必要なもの | 内容 |
| --- | --- |
| Apple Developer Program | 年 99 USD。個人／組織。TestFlight は無料の Apple ID では使えない（実機は 7 日で切れる sideload のみ） |
| Mac + Xcode 15 以降 | Archive → App Store Connect へアップロードする作業。iOS 17 SDK |
| App Store Connect | https://appstoreconnect.apple.com でアプリレコードを作成（Bundle ID は世界で一意） |
| 実機 iPhone | LAN API の動作確認はシミュレータ不可（同じ Wi-Fi にいる必要がある） |

### Windows しかない場合の選択肢

1. **クラウド Mac（推奨・最短）** — MacinCloud / MacStadium / さくらのマシン等を時間借り。Xcode を触るだけなので 1〜2 時間で初回アップロードまで行ける。
2. **GitHub Actions の macOS ランナー（無料枠あり）** — リポジトリを GitHub に置き、`xcodegen generate` → `xcodebuild archive` → `xcodebuild -exportArchive` でビルドし、アップロードは exportOptions の `destination: upload` か `fastlane pilot upload`（`xcrun altool` は 2023 年に廃止済み）。認証は App Store Connect の API キー（`.p8`）を Secrets に置く。ただし初回の証明書・Bundle ID 登録は Mac か Apple Developer ポータルで行う。
3. **Xcode Cloud** — Apple 純正のクラウドビルド。初回の有効化に Xcode（Mac）が必要。CI からの自動 TestFlight 配布向き。

> どの方法でも、最後は Apple Developer Program の Team ID と App Store Connect のアプリレコードが要ります。

## 1. このリポジトリ側で準備済みのもの

- `project.yml` に `MARKETING_VERSION` / `CURRENT_PROJECT_VERSION`（TestFlight は毎回ビルド番号を上げる必要がある）
- `ITSAppUsesNonExemptEncryption: false`（アップロード時の輸出コンプライアンス質問をスキップ）
- `NSLocalNetworkUsageDescription` と `NSAllowsLocalNetworking`（`http://192.168.x.x:47831` への接続許可）
- `AIFileStudio/Assets.xcassets/AppIcon.appiconset/icon-1024.png`（1024x1024・アルファ無し。無いとアップロードが弾かれる）
  - 再生成: `node ios/tools/make-icon.mjs`

## 2. Mac での手順

```bash
cd ios
xcodegen generate
open AIFileStudio.xcodeproj
```

1. Xcode → ターゲット `AIFileStudio` → Signing & Capabilities
   - Team に自分の Apple Developer チームを選択
   - Bundle Identifier を自分のものに変更（例 `com.yourname.aifilestudio`）。App Store Connect のアプリレコードと同じにする
2. 接続した iPhone で一度 Run し、実機で動くことを確認（TestFlight 版も同じ挙動）
3. 実機を外し、上部の scheme を **Any iOS Device (arm64)** にする
4. Product → **Archive**
5. Organizer → **Distribute App** → **App Store Connect** → **Upload**
6. App Store Connect → 対象アプリ → TestFlight タブ。処理完了（数分〜十数分）後にビルドが出る
7. 「内部テスト」グループに自分を追加 → iPhone の TestFlight アプリからインストール

### ビルド番号の上げ方（2 回目以降のアップロードで必須）

```bash
cd ios
# project.yml の CURRENT_PROJECT_VERSION を +1 して再生成するのが一番確実
xcodegen generate
```

同じビルド番号を再アップロードすると `ITMS-4238: Redundant Binary Upload` で弾かれます。

## 3. TestFlight の制限

- **内部テスター**: 最大 100 人（App Store Connect のユーザー）。**審査なし**ですぐ配布できる
- **外部テスター**: 最大 10,000 人。初回だけ **ベータアプリレビュー**（1〜2 日）が必要
- ビルドは **90 日で失効**（再アップロードが必要）
- アプリ自体の App Store 審査は TestFlight 配布には不要

## 4. このアプリ特有の注意

- **LAN 接続が前提**: TestFlight テスターには PC 側で「設定 → iOSアプリ」の LAN API を有効化し、URL とトークンを渡す必要がある。テスター向けに「同じ Wi-Fi に接続」「PC 側アプリを起動」を明記すること
- 初回起動時に「ローカルネットワークへのアクセス」を許可してもらう（拒否すると接続できない）。拒否した場合は 設定 → プライバシー → ローカルネットワーク で ON
- 外部テスト（ベータレビュー）では「PC 上のローカルサーバーに接続するツールで、単体では動作しない」ことをレビューノートに書く。これが無いと「動作しない」と判断され落ちることがある
- トークンは端末の UserDefaults に保存される。共有端末では使わない前提

## 5. つまずきポイント

| 症状 | 原因と対処 |
| --- | --- |
| `ITMS-90022: Missing required icon file` | アイコンがバンドルに入っていない。`ASSETCATALOG_COMPILER_APPICON_NAME=AppIcon` と `Assets.xcassets` を確認 |
| `ITMS-4238: Redundant Binary Upload` | ビルド番号が同じ。`CURRENT_PROJECT_VERSION` を上げる |
| `No signing certificate "iOS Distribution"` | Apple Developer Program 未加入、または Xcode の Accounts にチームが無い |
| アプリから PC に繋がらない | 同一 Wi-Fi か／PC のファイアウォールで 47831 を許可／トークン一致／ローカルネットワーク許可 |
| TestFlight で即クラッシュ | Xcode の Organizer → Crashes、または App Store Connect の TestFlight → フィードバックを確認 |
