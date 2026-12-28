FROM node:24-alpine

WORKDIR /app

# Значения по умолчанию для запуска без compose (`docker run`). В docker-compose.yml
# те же PORT/HOST/DB_PATH передаются через environment — PORT можно поменять, остальные
# фиксированы инфраструктурой контейнера.
ENV NODE_ENV=production \
    PORT=3000 \
    HOST=0.0.0.0 \
    DB_PATH=/app/data/potok.db

# Зависимости ставятся отдельным слоем и пересобираются только при изменении package*.json.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY server ./server
COPY public ./public

# Каталог базы данных. При использовании именованного тома владелец этой папки
# (node, uid 1000) наследуется томом.
RUN mkdir -p /app/data && chown -R node:node /app/data

USER node

EXPOSE 3000

# Проверка живости с учётом BASE_PATH (например, /tds/health).
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "const p=process.env.PORT||3000;let b=(process.env.BASE_PATH||'').trim().replace(/^\/?/,'/').replace(/\/+$/,'');if(b==='/')b='';fetch('http://127.0.0.1:'+p+b+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "--disable-warning=ExperimentalWarning", "server/index.js"]
