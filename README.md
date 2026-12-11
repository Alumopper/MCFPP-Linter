# MCFPP Linter 与 Prettier 插件

`mcfpp-linter` 为 MCFPP 提供 Node.js lint API、`mcfpp-lint` 命令和 Prettier 3 插件。要求 Node.js 20 或更高版本，使用 ESM。当前包尚未发布到 npm，请从本地仓库安装。

## 本地安装

在你的 MCFPP 工程目录中执行（假设两个仓库位于同一父目录）：

```sh
npm install --save-dev ../MCFPP-Linter prettier@^3
```

请按实际相对路径调整 `../MCFPP-Linter`。这会把本地包和 Prettier 3 加入工程依赖；在工程目录中用 `npx mcfpp-lint` 和 `npx prettier` 运行它们。也可在本仓库根目录运行 `npm install` 安装开发依赖，再用 `node bin/mcfpp-lint.mjs` 运行 CLI。

## Lint 命令

```sh
# 从当前目录递归检查 .mcfpp 文件
npx mcfpp-lint

# 检查指定文件或目录；显式指定的文件可使用任意扩展名
npx mcfpp-lint src examples/sample.mcfpp

# 输出机器可读 JSON
npx mcfpp-lint --format json src
# 等价写法
npx mcfpp-lint --json src

# 应用安全修复，并显示修复后仍存在的问题
npx mcfpp-lint --fix src

# 将 stdin 输入作为 MCFPP 检查，可指定诊断文件名
cat examples/sample.mcfpp | npx mcfpp-lint --stdin --stdin-filename examples/sample.mcfpp

# 仅允许最多 3 条警告
npx mcfpp-lint --max-warnings 3 src
```

Windows PowerShell 可用 `Get-Content -Raw examples/sample.mcfpp | npx mcfpp-lint --stdin --stdin-filename examples/sample.mcfpp` 输入标准输入。

| 参数 | 说明 |
| --- | --- |
| `[paths...]` | 文件或目录；省略时从当前工作目录递归选择 `.mcfpp` 文件。显式文件不限制扩展名。 |
| `--stdin`、`-` | 从标准输入读取，不能与路径参数并用。 |
| `--stdin-filename PATH` | 设置 stdin 诊断标签；必须同时使用 `--stdin`。 |
| `--format`、`--json` | 选择文本或单个 JSON 对象输出。 |
| `--config PATH` | 读取指定 JSON 配置路径（相对当前工作目录解析）。 |
| `--no-config` | 关闭自动配置发现。 |
| `--fix` | 应用不重叠且不会改动受保护文本的安全修复，再重新 lint。 |
| `--max-warnings N` | 剩余警告超过非负整数 `N` 时以状态码 1 退出；默认不限制。 |
| `--help`、`-h` | 显示帮助。 |
| `--version`、`-v` | 显示版本。 |

退出状态：`0` 表示通过；`1` 表示存在 lint 错误或警告数超过阈值；`2` 表示参数、配置或文件读写错误。默认 warning 不会使命令失败。`--fix` 对文件原子写回；stdin 模式下，文本格式把修复后的源码写到 stdout、诊断写到 stderr。JSON 始终输出一个对象，stdin 加 `--fix` 时会在结果中包含 `output` 字段。

## 配置与规则

CLI 从当前工作目录开始向父目录查找 `mcfpp-lint.config.json`，找到第一个就使用。也可用 `--config PATH` 指定，或用 `--no-config` 禁用发现。配置只接受 `rules` 与 `ignore` 两个键。`ignore` 是相对于配置文件目录的简单 glob 数组，支持 `*`、`**`、`?`，不支持否定模式；默认跳过 `.git`、`node_modules`、`.hg`、`.svn`。显式给出的文件仍按文件处理，任何扩展名都可检查。

```json
{
  "ignore": ["build/**", "generated/*.mcfpp"],
  "rules": {
    "no-trailing-whitespace": "error",
    "no-duplicate-imports": "off"
  }
}
```

严重程度可以是 `"off"`、`"warning"`、`"error"`，或数字 `0`、`1`、`2`（分别对应关闭、警告、错误）。未知规则、配置键或严重程度会作为配置错误退出（状态码 2）。

| 规则 | 默认级别 | `--fix` | 检查内容 |
| --- | --- | --- | --- |
| `syntax/unterminated-string` | error | 否 | 未闭合的普通或三引号字符串。 |
| `syntax/unterminated-interpolation` | error | 否 | 插值表达式缺少结束花括号。 |
| `syntax/unmatched-delimiter` | error | 否 | 非版本条件文件中的括号、方括号或花括号不匹配。 |
| `syntax/invalid-escape` | error | 否 | 当前字符串词法规则不支持的转义。 |
| `syntax/unexpected-character` | error | 否 | 当前扫描器不支持的字符。 |
| `syntax/invalid-directive` | error | 否 | 无效版本指令或条件嵌套。 |
| `syntax/removed-reference-syntax` | error | 否 | 已移除的公开 `ref expression` 语法；改用显式地址产生的 `ScoreRef` / `NBTRef<T>`。 |
| `no-duplicate-imports` | warning | 否 | 同一导入语句重复出现（别名和来源也参与比较）。 |
| `no-trailing-whitespace` | warning | 是 | 受保护源码区域以外的行尾空白。 |
| `final-newline` | warning | 是 | 非空文件末尾缺少换行。 |
| `no-mixed-indentation` | warning | 否 | 同一行的缩进前缀同时含空格和制表符。 |

诊断项包含 `ruleId`、`severity`、`message`、`line`、`column`、`endLine`、`endColumn`；可修复项另有 UTF-16 偏移的 `fix`。源码命令、字符串、三引号内容、注释和版本条件指令都受保护；自动修复只覆盖行尾空白和文件末尾换行。重复导入与混合缩进由规则报告，不自动改写。

扫描器识别 `ScoreRef`、`NBTRef<T>`。例如 `var hp = target.score["hp"]; hp.tryRead { value -> hp.set(value - 1); };` 使用普通引用值；普通局部变量不能通过 `ref local` 取地址。引用的类型、目标布局与上下文生命周期仍由编译器检查。Java/Kotlin MNI 内部的 `Ref<T>` 和 `ParamMode.REF` 不属于这条源码迁移规则。

## JavaScript API

包为 ESM，入口导出如下：

```js
import { lint, RULES, validateOptions, applyFixes } from "mcfpp-linter";
import { tokenize } from "mcfpp-linter/lexer";
import prettierPlugin from "mcfpp-linter/prettier";

const source = `func answer(): int { return 42 }`;
const { tokens, diagnostics: lexicalDiagnostics } = tokenize(source);
const diagnostics = lint(source, {
  rules: { "final-newline": "error" },
});
const fixedSource = applyFixes(source, diagnostics);

console.log(tokens, lexicalDiagnostics, diagnostics, fixedSource);
console.log(Object.keys(RULES), prettierPlugin.parsers.mcfpp);
validateOptions({ rules: { "no-duplicate-imports": "off" } });
```

`tokenize(source)` 回傳 `{ tokens, diagnostics }`。Token 包含 `kind`、`text`、`start`、`end`、`line`、`column`；偏移按 UTF-16 code unit 計，行列從 1 開始。`lint(source, options = {})` 回傳按源碼位置排序的診斷陣列。`options` 目前只接受 `rules`。`applyFixes(source, diagnostics)` 會檢查修復範圍、重疊及受保護 token；不合法或不安全時會丟出錯誤。`RULES` 提供各規則預設級別、說明與是否可修復的 metadata；`validateOptions(options)` 驗證選項並回傳解析後的規則級別。

## Prettier 3

在工程根目錄建立 `.prettierrc.json`，讓 Prettier 載入本地安裝的插件：

```json
{
  "plugins": ["mcfpp-linter/prettier"],
  "tabWidth": 4,
  "useTabs": false,
  "printWidth": 100,
  "endOfLine": "lf"
}
```

插件 parser 名稱是 `mcfpp`，並將 `.mcfpp` 註冊為 MCFPP 副檔名。命令列使用：

```sh
npx prettier --write "src/**/*.mcfpp"
npx prettier --check "src/**/*.mcfpp"
```

API 可透過插件路徑指定 parser 與 plugin：

```js
import * as prettier from "prettier";

const formatted = await prettier.format(source, {
  parser: "mcfpp",
  plugins: ["mcfpp-linter/prettier"],
  tabWidth: 4,
  useTabs: false,
  printWidth: 100,
  endOfLine: "lf",
});
```

插件遵循 Prettier 的 `languages`、`parsers`、`printers` 契約。可參閱 [Prettier 插件文件](https://prettier.io/docs/plugins) 與 [Prettier JavaScript API 文件](https://prettier.io/docs/api)。

格式化器基於無損詞法掃描，不是完整的 MCFPP 語法分析器或語義檢查器。含真實版本條件指令的檔案會整份保留原文（只可能統一 `endOfLine` 並補上 EOF 換行）；條件內容不會依 Minecraft 版本選擇或驗證。其他檔案保留已有語句換行和分號；只有安全的逗號參數／列表群組會盡力按 `printWidth` 換行。同一行 scope 與沒有逗號的外層括號呼叫會保守保留。`endOfLine` 會統一文字內部的換行，EOF 會補上換行。格式化成功不代表通過編譯器 parser、型別檢查或目標版本檢查。

## VS Code

目前的 `mcfpp-language-support` 擴充套件已註冊語言 ID `mcfpp` 和副檔名 `.mcfpp`。在開啟的 MCFPP 工程安裝本地 linter 與 Prettier 3 後，新增上述 `.prettierrc.json`，再於工程的 `.vscode/settings.json` 設定：

```json
{
  "[mcfpp]": {
    "editor.defaultFormatter": "esbenp.prettier-vscode",
    "editor.formatOnSave": true
  }
}
```

請安裝 VS Code 的 Prettier 擴充套件 `esbenp.prettier-vscode`。它會讀取工程內的 Prettier 設定與本地插件。VS Code 的語言 ID 與格式化提供者設定方式見 [Language Extensions 文件](https://code.visualstudio.com/api/language-extensions/overview)。lint 可在 VS Code 終端執行 `npx mcfpp-lint`；本套件目前沒有提供專屬 lint 診斷擴充功能。

## CI 範例

```yaml
- name: Install dependencies
  run: npm ci
- name: Lint MCFPP
  run: npx mcfpp-lint --max-warnings 0 src
- name: Check formatting
  run: npx prettier --check "src/**/*.mcfpp"
```

`npm ci` 要求工程已提交 lockfile。警告預設不使 lint 失敗；若 CI 要求零警告，設定 `--max-warnings 0`。本地來源路徑依賴在 CI 環境必須能從 checkout 取得相同相對路徑，或在工作流程先安裝／打包本地套件。

## 能力範圍

Lint 掃描字元、字串、插值、版本指令以及部分分隔符結構，並提供少量明確的風格規則；它不是完整 MCFPP parser、型別檢查器、語義分析器或版本條件求值器。含版本指令的檔案會跳過全檔括號平衡檢查，條件區塊只檢查指令結構，不會依目標 Minecraft 版本選取分支。請使用 MCFPP 編譯器完成完整語法、型別與目標版本驗證。

## 範例檔

- [`examples/mcfpp-lint.config.json`](examples/mcfpp-lint.config.json)：lint 規則和忽略路徑範例。
- [`examples/prettier.config.json`](examples/prettier.config.json)：Prettier 插件與格式選項。
- [`examples/vscode-settings.json`](examples/vscode-settings.json)：`mcfpp` 語言的格式化設定片段。
- [`examples/sample.mcfpp`](examples/sample.mcfpp)：有效的 MCFPP 範例。
