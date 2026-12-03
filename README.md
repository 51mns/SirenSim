# SirenSim — 救急車サイレン聴取シミュレーター

一般車両を運転しているとき、救急車のサイレンがどんな条件で聞こえにくくなるのかを、
物理演算と音響シミュレーションで体験できるWebアプリです。操作はゲーム、中身は科学シミュレーター。

**公開ページ:** https://51mns.github.io/SirenSim/

## 遊び方

1. 車種と窓を選んで「走行開始」。ヘッドホン推奨。速度・音楽・エアコン・救急車の方向などは「詳細設定」で変えられます。
2. 自車は自動でまっすぐ走ります。道路の車線数（片側1/2車線）や建物（なし・住宅街・ビル街）は走りながら変わります。交差点は100〜200 mごとにあり、交差道路も片側1車線か2車線です。救急車は対向・左右・後方の4方向から偏りなく来ます。
3. サイレンに気づいたら、右のスライダーを上に引き上げてブレーキ（下が0%、上が100%）。指を離すと解除して設定速度に戻ります。PCでは Space / ↑ / ↓ キーでも操作できます。
4. 走り終わると、俯瞰マップ（直接音・回折音・遮られた経路の色分け）と、耳元のサイレンと車内騒音のグラフで「なぜ聞こえにくかったか」を確認できます。
5. 「同じ走行を別の条件で聴く」で、車の動きはそのままに窓・音楽・車種だけを変えて聴き比べられます。

道の番号（シード）が同じなら、同じ道・同じタイミングで救急車が来ます。設定はURLで共有できます。

## 最初の版で計算していること

| 物理現象 | 内容 |
|---|---|
| 距離減衰・空気吸収 | 正面20m・高さ1.5mで90dB（法令上の下限、東京消防庁の測定と同じ測り方）を基準に、距離が2倍で約-6dB、空気吸収は20mとの差だけを引く |
| 地面の反射 | アスファルトでの反射を球面波の反射係数で計算（Delany–Bazley、流れ抵抗は舗装の実測アドミタンス β≈0.007 に合わせる）。直接音と位相込みで合成 |
| 建物の壁の反射 | 鏡像法で壁ごとの1回反射を計算。吸音率は建材の表、散乱は仮定。反射点が壁の端に近いとフレネル帯の分だけ弱める。いちばん強い反射は別の遅延・方向で再生し、結果の俯瞰マップに紫の線で描く |
| 2スピーカーの干渉・指向性 | 30cm間隔の2個のスピーカーからの音を、960Hz/770Hzそれぞれ位相込みで合成（打ち消し角 約36.5°/47.9°）。車体の散乱や空気の揺らぎの分として谷の深さは正面比 約-20dB で止める（仮定）。ビルに挟まれた道では壁の反射が別の向きから来るので、谷が埋まる |
| ドップラー効果 | 音の通り道の長さに合わせて遅延時間を連続的に変えることで自然に発生 |
| 建物の遮蔽・回折 | 建物の角を回り込む経路と屋根を越える経路（Kurze–Anderson / 前川の近似）。見通しの境目でも音が跳ねない |
| 車体の遮音 | 一般乗用車で 30dB @1kHz、+6dB/oct（米国運輸省 Volpe 1999 の7車種実測 25〜35 dB(A)、Howard ら 2011）。窓を開けると半開 -7dB・全開 -13dB（文献: 5〜15dB）。車種ごとの ±1〜2dB の差は仮定 |
| 車内騒音 | ロードノイズ・風切り音・エンジン音・モーター音・エアコン・音楽・雨。レベルは dB(A) で、一般乗用車は 40km/h で約61、60km/h で約66 dB(A) |
| 立体音響 | HRTF で左右の耳への到来方向を再現 |
| 再生音量の校正 | 各音源の波形を FFT や OfflineAudioContext で測り、A特性で計算どおりのレベルになるよう音量を決める。音の比は「再生音量」で変わらず、リミッターが効くと画面に表示 |
| 聞こえやすさ | サイレン周波数付近の臨界帯域（約1ERB）に入る騒音と比べて「聞こえ始め」を推定 |

まだ入れていないもの: FDTDなどの波動解析、壁での2回以上の反射と散らばった反射音（残響）、周辺車両、信号、詳しい聴覚マスキングモデル、実測データによる校正。

## 仮定値について

実車の遮音性能・走行騒音・スピーカーの指向特性などの実測データがまだないため、多くの数値は仮定値です。
すべて [`src/sim/assumptions.ts`](src/sim/assumptions.ts) にまとめ、「仮定」か「参考値」かを明記しています。実測値が手に入ったらこのファイルを書き換えるだけで反映されます。
アプリの「詳細設定」→「使っている数値」からも確認できます。

建物の寸法も仮定値です。住宅は2階建て（軒5.5〜6.5 m、棟まで約7〜9 m、間口9〜13 m、道路から1.5〜4 m下がる）、ビルは3〜11階（階高3.4 m、多くは約18〜38 m）としています。

サイレン音はプログラムで合成しています（第三者の録音は使っていません）。

参考にした文献:
- 東京消防庁「サイレン音の測定」: https://www.tfd.metro.tokyo.lg.jp/content/safetyreport/000007279.pdf
- Rapoza, Raslear, Rickley, *Railroad Horn Systems Research*, DOT/FRA/ORD-99/10, 1999（車の挿入損失 25〜35 dB(A)、窓開けで 5〜15 dB 低下）: https://rosap.ntl.bts.gov/view/dot/8447/dot_8447_DS1.pdf
- Howard, Maddern, Privopoulos, "Acoustic characteristics for effective ambulance sirens", *Acoustics Australia* 39(2), 2011（1kHz以上で30dB超、窓開けで車内騒音+8dB、スピーカー真横-11dB）: https://acoustics.asn.au/journal/2011/2011_39_2_Howard.pdf
- 岡部「乗用車の走行時における車内音圧レベルと周波数スペクトラム解析」（10車種の車内騒音。40km/hで54〜72 dB(A)）: https://hosei.ecats-library.jp/da/repository/00022544/tamaken_34_p1.pdf
- NBSIR 78-1541（アスファルト舗装の音響アドミタンス）: https://nvlpubs.nist.gov/nistpubs/Legacy/IR/nbsir78-1541.pdf
- Heutschi, "Coherent and incoherent reflections at building facades"（外壁の凹凸による散乱）: https://www.ioa.org.uk/system/files/proceedings/k_heutschi_coherent_and_incoherent_reflections_at_building_facades.pdf
- 建材の吸音率表（pyroomacoustics の材料データベース）: https://pyroomacoustics.readthedocs.io/en/latest/_sources/pyroomacoustics.materials.database.rst.txt

## 開発

```
npm install
npm run dev      # 開発サーバー
npm test         # 音響計算のテスト（干渉角、回折の連続性、遮音など）
npm run build    # dist/ に出力
```

構成: TypeScript / three.js（3D）/ Web Audio API（音声合成・立体音響）/ Vite。`main` に push すると GitHub Actions で GitHub Pages に公開されます。

```
src/sim/assumptions.ts  仮定値と参考値
src/sim/acoustics.ts    音響物理（干渉・回折・遮音）
src/sim/course.ts       シード付きのコース生成と救急車の動き
src/sim/noise.ts        車内騒音のレベル
src/sim/run.ts          走行と記録、結果の評価
src/audio/engine.ts     Web Audio のグラフ
src/render/scene.ts     運転席視点の3D
src/ui/results.ts       俯瞰マップと音のグラフ
```
