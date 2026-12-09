# Mac なし・無料で iPhone に入れる（サイドロード）

Apple Developer Program（年 99 USD）を使わず、**無料の Apple ID** で iPhone に入れる手順です。

## 前提と制限

- iOS **17.1 以降**では TrollStore（期限なし・署名不要）は使えない → この方法しかない
- 無料 Apple ID の開発者証明書は **7 日で失効** → 同じ PC で再署名すればまた 7 日使える
- 1 台の Apple ID で同時に使えるアプリは **3 個まで**（サイドロードしたアプリのみ）
- Apple ID の **2 要素認証** が必須
- 会社・学校の管理端末（MDM）では署名が通らないことがある
- Mac は不要。ビルドは GitHub の macOS ランナー、署名は Windows の Sideloadly / AltStore

> これは正規の開発者証明書を使う方法であり、端末のジェイルブレイクではない。
> iOS の保証やセキュリティ設定はそのまま。

## 全体の流れ

```
[GitHub Actions / macOS]  xcodegen → xcodebuild → 署名なし .ipa  (artifact)
        ↓ ダウンロード
[Windows]  Sideloadly → 無料 Apple ID で署名 → USB で iPhone に転送
        ↓ 7 日後
[Windows]  もう一度署名（データは残る）
```

## 1. GitHub にリポジトリを作る

1. GitHub で新しいリポジトリを作る（公開・非公開どちらでも可。無料枠は macOS が 10 倍消費なので、公開が安全）
2. このプロジェクトの `ios/` と `.github/workflows/ios-ipa.yml` を置く
   - リポジトリ直下に `ios/` がある構成を想定（`working-directory: ios`）
   - `ios/` だけを別リポジトリにする場合は、ワークフローの `working-directory` を `""` にする
3. コミットして push する

`ios/` の中身だけで動きます（Electron 側のファイルは不要）。

## 2. .ipa を作る

1. GitHub の **Actions** タブ → `Build unsigned IPA` → **Run workflow**
2. 3〜6 分で完了する。失敗した場合はログの `Archive` か `Package IPA` を見る
3. 実行結果のページ下部 **Artifacts** から `AIFileStudio-unsigned-ipa` をダウンロード
4. zip を展開すると `AIFileStudio-unsigned.ipa` が出てくる

## 3. Windows で署名して iPhone に入れる

1. https://sideloadly.io から Sideloadly をインストール
   - iPhone を認識しない場合は Apple の「Apple Devices」または iTunes を入れてドライバを用意する
2. iPhone を USB で接続し、「このコンピュータを信頼」を押す
3. Sideloadly の **IPA** 欄に `AIFileStudio-unsigned.ipa` を入れる
4. **Apple ID** 欄に自分の Apple ID を入れる（パスワードは Apple のサーバーに直接送られる。Sideloadly には保存されない）
5. **Start** → 2 要素認証コードを求められたら入力
6. iPhone 側: 設定 → 一般 → VPN とデバイス管理 → デベロッパAPP → 自分の Apple ID を**信頼**
7. ホーム画面の AI File Studio を起動

### 自動更新にしたい場合（AltStore）

AltServer（Windows 常駐）＋ AltStore を iPhone に入れると、同じ Wi-Fi にいる間に
7 日期限を自動で更新できる。手動の再署名が不要になる。ただし AltServer を PC で起動しておく必要がある。

## 4. 7 日ごとの更新

期限が切れるとアプリが起動しなくなる（「デベロッパを信頼できません」等）。

1. もう一度 Sideloadly で**同じ .ipa** を署名して入れる（`.ipa` を残しておく）
2. アプリのデータ（保存したサーバー URL・トークン）は**消えない**
3. アプリを削除するとデータも消えるので、削除しない

毎回ビルドし直す必要はない。コードを変えたときだけ Actions を回す。

## 5. つまずきポイント

| 症状 | 対処 |
| --- | --- |
| Actions が `xcodegen: command not found` | `brew install xcodegen` のステップが失敗している。ログを確認 |
| `Archive` が `No signing certificate` で失敗 | ワークフローの `CODE_SIGNING_ALLOWED=NO` 等が消えていないか確認 |
| IPA が artifact に無い | `Package IPA` で `.app` が見つかっていない。ログの `find` 出力を見る |
| Sideloadly が端末を認識しない | Apple Devices / iTunes を入れる。USB ケーブルを変える。ロック解除して「信頼」 |
| `Failed to load provisioning` / 署名エラー | Apple ID かパスワードが違う、2 要素認証未設定、無料枠の 3 アプリ上限に達している |
| `Unable to install ... maximum number of apps` | 他のサイドロードアプリを消す |
| 起動時にクラッシュ | iOS のバージョンと Deployment Target（17.0）を確認。Sideloadly のログを見る |
| アプリから PC に繋がらない | 同じ Wi-Fi、PC 側で LAN API 有効、ファイアウォールで 47831 許可、トークン一致、ローカルネットワーク許可 ON |

## 6. 別の選択肢

- **年 99 USD を払う**: TestFlight で 90 日有効、外部テスターにも配れる（[TESTFLIGHT.md](TESTFLIGHT.md)）
- **Web 版（PWA）にする**: インストール不要で期限も無い。ただし iOS 版を作り直す必要がある
