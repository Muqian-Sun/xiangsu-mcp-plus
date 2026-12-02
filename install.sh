#!/bin/bash
# macOS bootstrap: runs before Node/npm are available. Keep main's invocation last so a
# partially downloaded script cannot start an installation.
set -euo pipefail

main() {
  if [ "$(uname -s)" != Darwin ]; then
    echo '像塑 MCP Plus 目前只支持 macOS。' >&2
    exit 1
  fi
  local arch
  case "$(uname -m)" in
    arm64) arch=arm64 ;;
    x86_64) arch=x64 ;;
    *) echo '不支持的 Mac 处理器架构。' >&2; exit 1 ;;
  esac

  local state="${XIANGSU_MCP_PLUS_STATE:-$HOME/.xiangsu-mcp-plus}"
  mkdir -p "$state"
  state="$(cd "$state" && pwd -P)"
  local work
  work="$(mktemp -d "$state/.install.XXXXXX")"
  trap "$(printf 'rm -rf -- %q' "$work")" EXIT

  # 24 is the minimum in package.json. Prefer our previously downloaded runtime, then
  # an existing Node/npm pair; a private runtime needs neither sudo nor shell config.
  local node_bin="$state/node/bin" candidate
  if ! runtime_works "$node_bin"; then
    candidate="$(command -v node || true)"
    if [ -n "$candidate" ] && runtime_works "$(dirname "$candidate")"; then
      node_bin="$(cd "$(dirname "$candidate")" && pwd -P)"
    else
      echo '正在安装 Node.js 24…'
      local archive version
      curl -fsSL https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt -o "$work/SHASUMS256.txt"
      # Require exactly one matching official archive, then pin its version for the
      # download so a new release between the two requests cannot mix versions.
      if ! awk -v arch="$arch" '
        $2 ~ "^node-v24\\.[0-9]+\\.[0-9]+-darwin-" arch "\\.tar\\.gz$" { print; count++ }
        END { if (count != 1) exit 1 }
      ' "$work/SHASUMS256.txt" > "$work/checksum.txt"; then
        echo '安装失败：Node.js 官方清单中未找到唯一匹配的安装包。' >&2
        exit 1
      fi
      read -r _ archive < "$work/checksum.txt"
      version="${archive#node-}"
      version="${version%-darwin-*}"
      curl -fsSL "https://nodejs.org/dist/$version/$archive" -o "$work/$archive"
      (cd "$work" && shasum -a 256 -c checksum.txt)
      tar -xzf "$work/$archive" -C "$work"
      if ! runtime_works "$work/${archive%.tar.gz}/bin"; then
        echo '安装失败：下载的 Node.js / npm 无法运行或版本不满足 Node.js 24+。' >&2
        exit 1
      fi
      rm -rf "$state/node"
      mv "$work/${archive%.tar.gz}" "$state/node"
    fi
  fi

  export PATH="$node_bin:$PATH"
  local package_spec="${1:-@muqian/xiangsu-mcp-plus@latest}"
  echo "正在安装 ${package_spec}…"
  "$node_bin/npm" install --prefix "$state/app" --omit=dev --no-audit --no-fund "$package_spec"
  local server="$state/app/node_modules/@muqian/xiangsu-mcp-plus/src/server.mjs"
  if [ ! -f "$server" ]; then
    echo "安装失败：未找到 MCP 服务入口 $server" >&2
    exit 1
  fi

  mkdir -p "$state/bin"
  # Bash %q handles spaces and shell metacharacters in home/runtime paths. GUI
  # clients can start this absolute path without loading the user's shell profile.
  {
    printf '#!/bin/bash\nset -euo pipefail\n'
    printf 'export XIANGSU_MCP_PLUS_STATE=%q\n' "$state"
    printf 'export PATH=%q:"$PATH"\n' "$node_bin"
    printf 'exec %q %q "$@"\n' "$node_bin/node" "$server"
  } > "$work/launcher"
  chmod +x "$work/launcher"
  mv "$work/launcher" "$state/bin/xiangsu-mcp-plus"
  echo "安装完成，MCP 启动路径：$state/bin/xiangsu-mcp-plus"
  printf 'Claude Code: claude mcp add -s user xiangsu -- %q\n' "$state/bin/xiangsu-mcp-plus"
  printf 'Codex: codex mcp add xiangsu -- %q\n' "$state/bin/xiangsu-mcp-plus"
}

runtime_works() {
  [ -x "$1/node" ] && [ -x "$1/npm" ] &&
    "$1/node" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)' &&
    PATH="$1:$PATH" "$1/npm" --version >/dev/null 2>&1
}

main "$@"
