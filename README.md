# Auditoria da Manutenção

Aplicação web de auditoria de manutenção, sem login. As auditorias e os dados das plantas são servidos por uma API Node.js e armazenados em um PostgreSQL compartilhado.

## Requisitos

- Node.js 20.6 ou superior e npm.
- Docker Engine com Docker Compose, ou uma instância PostgreSQL 15+ acessível.

## Instalação e execução local

```sh
npm install
cp .env.example .env
```

Edite `.env` antes de iniciar. Troque as senhas de exemplo e codifique caracteres especiais das credenciais como URL-encoding em `DATABASE_URL`. O arquivo `.env` está no `.gitignore` e não deve ser compartilhado.

Inicie o banco local:

```sh
docker compose up -d postgres
docker compose ps
```

O PostgreSQL fica exposto somente em `127.0.0.1`. O Compose cria um usuário administrador do contêiner e um usuário de aplicação separado, sem privilégios de superusuário. Para usar PostgreSQL instalado fora do Docker, configure `DATABASE_URL` e as variáveis SSL no `.env`.

Crie o esquema:

```sh
npm run migrate
```

Inicie a aplicação:

```sh
npm start
```

Abra <http://localhost:3000>. Para parar o servidor, use `Ctrl+C`. Comandos do banco:

```sh
docker compose stop postgres    # parar preservando os dados
docker compose start postgres   # iniciar novamente
docker compose restart postgres # reiniciar
docker compose down             # remover o contêiner, preservar o volume
```

Não use `docker compose down -v` se precisar preservar o banco.

## Estrutura e segurança

- `server.js`: API compartilhada, validação e arquivos estáticos.
- `scripts/db.js`: pool PostgreSQL configurável por variáveis de ambiente.
- `migrations/`: migrations SQL versionadas; `npm run migrate` as aplica em transação e com lock consultivo.
- A migration `002` prepara o espaço de trabalho compartilhado e remove a tabela de sessões antiga, sem apagar auditorias existentes.
- `test/`: testes de integração contra PostgreSQL.
- O site e a API não exigem login; as auditorias são compartilhadas entre os acessos ao mesmo servidor e banco.
- A API usa consultas parametrizadas, valida dados no servidor, limites de payload e checagem de origem para requisições que alteram dados.
- Auditorias e imagens têm chaves estrangeiras com exclusão em cascata; as tabelas mantêm índices para os filtros usados pela API.
- Auditorias são lidas pela API em páginas de 200 registros; fotos são armazenadas separadamente como `bytea`.

Em produção, use HTTPS, `NODE_ENV=production`, `HOST=0.0.0.0` atrás de um proxy HTTPS, credenciais exclusivas e `DATABASE_SSL=true` quando exigido pelo provedor. Como não há login, qualquer pessoa que consiga acessar o site pode visualizar e alterar as auditorias; restrinja o acesso pela rede quando necessário. Configure o PostgreSQL para aceitar conexões apenas da aplicação e planeje backups externos. A role de aplicação não é superusuária, mas precisa de permissão `CREATE` no schema para executar migrations.

## Migrations e testes

Após configurar `DATABASE_URL`:

```sh
npm run migrate
npm test
```

As migrations não removem dados automaticamente. Novas alterações devem ser adicionadas em um arquivo SQL numerado posterior; não edite uma migration já aplicada em ambientes compartilhados.

## Migração de dados locais existentes

Auditorias antigas ficam no IndexedDB do navegador e não podem ser lidas diretamente pelo servidor. Ao abrir a aplicação atualizada no mesmo navegador, ela detecta os dados locais e pergunta se devem ser mesclados com os dados salvos. A confirmação importa plantas, auditorias e fotos em uma transação; os dados locais não são apagados. A importação também está disponível pela opção **Restaurar backup** usando um arquivo JSON já exportado.

Faça um backup pela aplicação antes de migrar e valide os totais após a importação. A mesclagem atualiza auditorias com IDs iguais e acrescenta as demais.

## Administração, backup e restauração

Para inspecionar tabelas, use `psql` com as credenciais administrativas locais:

```sh
docker compose exec postgres sh -lc 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
```

No `psql`, `\dt` lista tabelas e `\d audits` mostra a estrutura. Também é possível conectar ferramentas como pgAdmin ou DBeaver ao host `127.0.0.1`, porta configurada em `POSTGRES_PORT`.

Backup do PostgreSQL:

```sh
docker compose exec -T postgres sh -lc 'pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"' \
  > maintenance-$(date +%F).sql
```

Para validar ou restaurar sem sobrescrever o banco atual, crie um banco vazio separado:

```sh
docker compose exec postgres sh -lc 'createdb -U "$POSTGRES_USER" maintenance_restore'
docker compose exec postgres sh -lc \
  'psql -U "$POSTGRES_USER" -d maintenance_restore -c "GRANT CONNECT ON DATABASE maintenance_restore TO \"$POSTGRES_APP_USER\"; GRANT USAGE, CREATE ON SCHEMA public TO \"$POSTGRES_APP_USER\";"'
cat maintenance-backup.sql | docker compose exec -T postgres \
  sh -lc 'psql -U "$POSTGRES_USER" -d maintenance_restore'
```

Teste backups e restaurações em uma instância separada antes de substituir dados. Para abrir a cópia restaurada, altere temporariamente `DATABASE_URL` para `maintenance_restore` e aplique migrations pendentes. Não restaure por cima de um banco em uso sem um plano de recuperação aprovado. A aplicação também oferece backup JSON compatível com **Restaurar backup**; ele não substitui o backup completo do PostgreSQL.
