#!/usr/bin/env bash
# Aplica, em ordem, a base do ungoogled-chromium, a camada de Mac dele e as modificações do Clearcote,
# e anota cada trecho que não entrou. Não para no primeiro erro: o objetivo é medir o tamanho do trabalho.
set -euo pipefail
MAC=536d0335662e802bbca3efe6a2809f938a6925fb   # ungoogled-chromium-macos 159.0.8154.112-1.1
CLEARCOTE=v0.1.0-pre.28
mkdir -p "$WORK" "$OUT"; cd "$WORK"

git clone -q https://github.com/ungoogled-software/ungoogled-chromium-macos.git mac
git -C mac checkout -q "$MAC"; git -C mac submodule update -q --init
git clone -q --depth 1 --branch "$CLEARCOTE" https://github.com/clearcotelabs/clearcote-browser.git clearcote
UG=mac/ungoogled-chromium; SRC="$WORK/src"; mkdir -p cache
python3 "$UG/utils/downloads.py" retrieve -c cache -i "$UG/downloads.ini"
python3 "$UG/utils/downloads.py" unpack -c cache -i "$UG/downloads.ini" -- "$SRC"
rm -rf cache; df -h / | tail -1
python3 "$UG/utils/prune_binaries.py" "$SRC" "$UG/pruning.list" || true
python3 "$UG/utils/patches.py" apply "$SRC" "$UG/patches" mac/patches
echo "Base para Mac: aplicada"

apply() { # pasta, nome
  local log="$OUT/$2.log" ok=0
  patch -p1 -N --no-backup-if-mismatch -r - -d "$SRC" < "$1/$2" > "$log" 2>&1 && ok=1
  local total failed fuzz
  total=$(grep -c '^@@' "$1/$2" || true)
  failed=$(grep -cE '^Hunk #[0-9]+ (FAILED|ignored)' "$log" || true)
  fuzz=$(grep -c 'with fuzz' "$log" || true)
  echo "| $2 | $([ $ok = 1 ] && echo sim || echo NÃO) | $total | $failed | $fuzz |" | tee -a "$OUT/resumo.md"
}
printf '| Modificação | Entrou | Trechos | Recusados | Aproximados |\n|---|---|---|---|---|\n' > "$OUT/resumo.md"
while IFS= read -r line; do
  name="$(printf '%s' "${line%%#*}" | tr -d '[:space:]')"
  [ -z "$name" ] || apply clearcote/patches "$name"
done < clearcote/patches/series
for file in clearcote/patches/macos-150/*.patch; do apply clearcote/patches/macos-150 "$(basename "$file")"; done

# Onde o código novo separa os sistemas: é o que precisa de atenção no Mac.
grep -hE '^\+.*IS_(MAC|WIN|APPLE|LINUX)\b' clearcote/patches/*.patch | sort | uniq -c | sort -rn > "$OUT/sistemas.txt" || true
cat "$OUT/resumo.md" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
