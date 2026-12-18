#!/bin/sh
# 构建「创建看板图标.exe」：Win32 + COM IShellLink，单文件、无 PowerShell/VBS 依赖
set -e
cd "$(dirname "$0")"

CC=x86_64-w64-mingw32-gcc
RC=x86_64-w64-mingw32-windres
OUT=../../dist/创建看板图标.exe

mkdir -p ../../dist

$RC icon.rc -O coff -o icon.o
$CC main.c icon.o -o "$OUT" \
    -mwindows -O2 -s -Wall -Wextra \
    -lole32 -luuid -lshell32 -luser32 -lkernel32
rm -f icon.o

echo "built: $OUT"
ls -l "$OUT"
