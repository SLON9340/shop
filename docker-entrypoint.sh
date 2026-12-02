#!/bin/sh
# Постоянный диск хостинга часто подключается с владельцем root.
# Если контейнер запущен от root: создаём папки, отдаём их пользователю node
# и запускаем сервер уже без прав root. Иначе просто запускаем.
set -e
if [ "$(id -u)" = "0" ]; then
  mkdir -p /data/uploads
  chown -R node:node /data 2>/dev/null || echo "Предупреждение: не удалось сменить владельца /data"
  exec setpriv --reuid=node --regid=node --init-groups "$@"
fi
exec "$@"
