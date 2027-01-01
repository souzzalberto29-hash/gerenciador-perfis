#!/usr/bin/env bash
# Etapas da montagem do navegador para Mac: ferramentas | preparar | montar
set -euo pipefail
MAC=536d0335662e802bbca3efe6a2809f938a6925fb   # ungoogled-chromium-macos 159.0.8154.112-1.1
CLEARCOTE=v0.1.0-pre.28
BASE="$GITHUB_WORKSPACE"; M="$BASE/motor"; SRC="$M/build/src"; CC="$BASE/clearcote"
mkdir -p "$BASE/registro"

ferramentas() {
  git clone -q https://github.com/ungoogled-software/ungoogled-chromium-macos.git "$M"
  git -C "$M" checkout -q "$MAC"; git -C "$M" submodule update -q --init
  cp "$M"/.github/scripts/* "$M/"
  git clone -q --depth 1 --branch "$CLEARCOTE" https://github.com/clearcotelabs/clearcote-browser.git "$CC"
  ls -d /Applications/Xcode*; sudo rm -rf "${ANDROID_HOME:-/nao-existe}"
  (cd "$M" && ./github_prepare_xcode.sh)
  xcodebuild -downloadComponent MetalToolchain || echo "Metal já incluído, ou não baixou"
  sudo mdutil -a -i off >/dev/null || true
  (cd "$M" && ./github_setup_env_toolchain.sh arm64) > "$BASE/registro/ferramentas.log" 2>&1
  brew install -q gpatch zstd >> "$BASE/registro/ferramentas.log" 2>&1
  sysctl -n hw.ncpu hw.memsize; df -h /
}

# O andamento vai em pedaços para a próxima parte.
guardar() {
  mkdir -p "$BASE/andamento"; rm -f "$BASE"/andamento/*
  tar -C "$M/build" -cf - src | zstd -3 -T0 -q -o "$BASE/andamento/src.tar.zst"
  (cd "$BASE/andamento" && shasum -a 256 src.tar.zst > soma.txt); ls -lh "$BASE/andamento"
}

preparar() {
  # 900 e 905 só mexem em arquivos do Windows, e não existem do mesmo jeito na base de Mac.
  mkdir -p "$M/patches/clearcote"
  { sed 's/#.*//' "$CC/patches/series" | tr -d ' \t\r' | grep -vE '^$|^90[05]-' | sed 's#^#patches/#'
    (cd "$CC" && ls patches/macos-150/*.patch); } | while IFS= read -r file; do
    cp "$CC/$file" "$M/patches/clearcote/"; echo "clearcote/$(basename "$file")" >> "$M/patches/series"
  done
  # Montagem de teste: sem a otimização final, que dobra o tempo e a memória. A de venda volta a ter.
  sed -i '' -e 's/^chrome_pgo_phase=.*/chrome_pgo_phase=0/' -e 's/^use_thin_lto=.*/use_thin_lto=false/' \
    -e 's/^symbol_level=.*/symbol_level=0/' "$M/flags.macos.gn"
  echo 'angle_enable_hlsl=true' >> "$M/flags.macos.gn"
  cd "$M"
  PATCH_BIN="$(command -v gpatch)" ./github_fetch_resources.sh arm64 > "$BASE/registro/codigo.log" 2>&1 \
    || { tail -60 "$BASE/registro/codigo.log"; exit 1; }
  bash "$CC/scripts/provision-macos-fonts.sh" "$SRC"
  ./github_before_build.sh arm64 > "$BASE/registro/configuracao.log" 2>&1 \
    || { tail -80 "$BASE/registro/configuracao.log"; exit 1; }
  cat "$SRC/out/Default/args.gn"; df -h /
  guardar; echo "estado=continua" >> "$GITHUB_OUTPUT"
}

montar() {
  (cd "$BASE/andamento" && shasum -a 256 -c soma.txt)
  mkdir -p "$M/build"; zstd -dc "$BASE/andamento/src.tar.zst" | tar -C "$M/build" -xf -
  rm -f "$BASE"/andamento/*; df -h /
  local left=$(( INICIO + 290 * 60 - $(date +%s) )) code=0
  cd "$SRC"
  gtimeout -k 7m -s TERM "${left}s" ninja -C out/Default chrome > "$BASE/registro/montagem.log" 2>&1 || code=$?
  grep -E '^\[[0-9]+/' "$BASE/registro/montagem.log" | tail -1 | cut -c1-120; df -h /
  if [ "$code" = 124 ]; then guardar; echo "estado=continua" >> "$GITHUB_OUTPUT"; return; fi
  if [ "$code" != 0 ]; then grep -nE 'error:|FAILED' "$BASE/registro/montagem.log" | head -60; tail -40 "$BASE/registro/montagem.log"; exit "$code"; fi
  mkdir -p "$BASE/pronto"
  CHROMIUM_SRC_DIR="$SRC" MACOS_AD_HOC_SIGNING=1 "$M/sign_and_package_app.sh" "$BASE/pronto/motor-mac-arm64-teste.dmg"
  (cd "$BASE/pronto" && shasum -a 256 *.dmg > SHA256SUMS.txt)
  # Abre uma vez, só para saber se funciona.
  echo '<pre></pre><script>document.querySelector("pre").textContent=JSON.stringify({ua:navigator.userAgent,plataforma:navigator.platform,nucleos:navigator.hardwareConcurrency,robo:navigator.webdriver})</script>' > "$BASE/prova.html"
  gtimeout 90 "$SRC/out/Default/Chromium.app/Contents/MacOS/Chromium" --headless=new --no-first-run --user-data-dir="$BASE/prova" \
    --fingerprint=42 --fingerprint-platform=macos --fingerprint-brand=Chrome --dump-dom "file://$BASE/prova.html" 2> "$BASE/registro/prova.log" \
    | tee "$BASE/pronto/prova.txt" || echo "::warning::o navegador montou, mas a prova de abertura falhou"
  echo "estado=pronto" >> "$GITHUB_OUTPUT"
}

"$1"
