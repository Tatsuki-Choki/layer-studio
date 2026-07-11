#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Command, InvalidArgumentError } from 'commander';
import WebSocket from 'ws';
import {
  commandBatchSchema,
  createLayer,
  type AlignmentMode,
  type CommandBatch,
  type DocumentEnvelope,
  type EditorCommand,
  type Layer,
  type LayerType,
} from '@layer-studio/core';
import { CliApiError, StudioClient } from './client.js';

type GlobalOptions = { serverUrl: string; json?: boolean };
type MutationOptions = { ifRevision?: number };

const program = new Command();
const clientId = randomUUID();

function numberValue(value: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new InvalidArgumentError('数値を指定してください');
  return parsed;
}

function integerValue(value: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) throw new InvalidArgumentError('整数を指定してください');
  return parsed;
}

function booleanValue(value: string): boolean {
  if (value === 'true' || value === '1') return true;
  if (value === 'false' || value === '0') return false;
  throw new InvalidArgumentError('true または false を指定してください');
}

function globals(): GlobalOptions {
  return program.opts<GlobalOptions>();
}

function client(): StudioClient {
  return new StudioClient(globals().serverUrl.replace(/\/$/, ''));
}

function output(value: unknown, human?: (value: any) => string): void {
  if (globals().json || !human) {
    process.stdout.write(`${JSON.stringify(value, null, globals().json ? 0 : 2)}\n`);
  } else {
    process.stdout.write(`${human(value)}\n`);
  }
}

async function readInput(path: string): Promise<string> {
  if (path !== '-') return readFile(resolve(path), 'utf8');
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

async function currentEnvelope(documentId: string): Promise<DocumentEnvelope> {
  return client().getDocument(documentId);
}

async function mutate(documentId: string, commands: EditorCommand[], options: MutationOptions): Promise<DocumentEnvelope> {
  const snapshot = await currentEnvelope(documentId);
  const batch: CommandBatch = commandBatchSchema.parse({
    commandId: randomUUID(),
    clientId,
    baseRevision: options.ifRevision ?? snapshot.revision,
    commands,
  });
  return client().sendCommands(documentId, batch);
}

function addMutationRevision(command: Command): Command {
  return command.option('--if-revision <revision>', '指定revisionの場合だけ変更', integerValue);
}

program
  .name('layerctl')
  .description('Layer Studioをブラウザと同じAPIから操作するCLI')
  .version('0.1.0')
  .option('--server-url <url>', 'Layer Studio API URL', process.env.CANVAS_SERVER_URL ?? 'http://127.0.0.1:4310')
  .option('--json', '機械可読JSONだけを標準出力へ表示');

program.command('serve')
  .description('ローカルサーバーを起動')
  .option('--open', '起動後にブラウザを開く')
  .option('--data-dir <path>', '保存先を上書き')
  .action(async (options: { open?: boolean; dataDir?: string }) => {
    const args = ['--filter', '@layer-studio/server', 'start'];
    const env = {
      ...process.env,
      ...(options.open ? { LAYER_STUDIO_OPEN: '1' } : {}),
      ...(options.dataDir ? { LAYER_STUDIO_DATA_DIR: resolve(options.dataDir) } : {}),
    };
    const child = spawn('pnpm', args, { cwd: resolve(import.meta.dirname, '../../..'), env, stdio: 'inherit' });
    await new Promise<void>((resolvePromise, reject) => {
      child.once('error', reject);
      child.once('exit', (code) => code === 0 ? resolvePromise() : reject(new Error(`server exited: ${code}`)));
    });
  });

const documentCommand = program.command('document').description('文書を管理');
documentCommand.command('list').description('文書一覧').action(async () => {
  const result = await client().listDocuments();
  output(result, ({ documents }) => documents.length === 0
    ? '文書はありません'
    : documents.map((item: any) => `${item.id ?? item.document?.id}\t${item.name ?? item.document?.name}\tr${item.revision}`).join('\n'));
});
documentCommand.command('create')
  .description('文書を作成')
  .option('--name <name>', '文書名')
  .option('--width <px>', '幅', numberValue, 1080)
  .option('--height <px>', '高さ', numberValue, 1080)
  .option('--background <color>', '背景色', '#fffdf8')
  .action(async (options) => {
    const result = await client().createDocument(options);
    output(result, (value) => `${value.document.id}\t${value.document.name}\tr${value.revision}`);
  });
documentCommand.command('show').argument('<document>').action(async (documentId) => output(await currentEnvelope(documentId)));
addMutationRevision(documentCommand.command('set')
  .argument('<document>')
  .option('--name <name>')
  .option('--width <px>', 'アートボード幅', numberValue)
  .option('--height <px>', 'アートボード高さ', numberValue)
  .option('--background <color>'))
  .action(async (documentId, options) => {
    const canvas = Object.fromEntries(['width', 'height', 'background']
      .filter((key) => options[key] !== undefined)
      .map((key) => [key, options[key]]));
    const patch = {
      ...(options.name !== undefined ? { name: options.name } : {}),
      ...(Object.keys(canvas).length > 0 ? { canvas } : {}),
    };
    output(await mutate(documentId, [{ type: 'document.patch', patch }], options));
  });

const layerCommand = program.command('layer').description('レイヤーを管理');
layerCommand.command('list').argument('<document>').option('--tree', '背面から前面へ表示').action(async (documentId, options) => {
  const envelope = await currentEnvelope(documentId);
  const page = envelope.document.pages[0]!;
  const order = options.tree ? page.layerOrder : [...page.layerOrder].reverse();
  const layers = order.map((id, index) => ({ index, ...page.layers[id] }));
  output(layers, (value) => value.map((layer: Layer & { index: number }) =>
    `${layer.index}\t${layer.id}\t${layer.type}\t${layer.visible ? 'visible' : 'hidden'}\t${layer.locked ? 'locked' : 'unlocked'}\t${layer.name}`).join('\n'));
});
layerCommand.command('show').argument('<document>').argument('<layer>').action(async (documentId, layerId) => {
  const envelope = await currentEnvelope(documentId);
  const layer = envelope.document.pages[0]!.layers[layerId];
  if (!layer) throw new CliApiError(`Layer not found: ${layerId}`, 404, 'NOT_FOUND');
  output(layer);
});

const addLayer = addMutationRevision(layerCommand.command('add')
  .argument('<document>')
  .argument('<type>', 'text|rectangle|ellipse|line|path|image|shape')
  .option('--name <name>')
  .option('--x <px>', 'X座標', numberValue)
  .option('--y <px>', 'Y座標', numberValue)
  .option('--width <px>', '幅', numberValue)
  .option('--height <px>', '高さ', numberValue)
  .option('--rotation <deg>', '回転角', numberValue)
  .option('--opacity <0..1>', '不透明度', numberValue)
  .option('--text <value>')
  .option('--fill <color>')
  .option('--stroke <color>')
  .option('--stroke-width <px>', '線幅', numberValue)
  .option('--font-size <px>', 'フォントサイズ', numberValue)
  .option('--flip-y', '線を右上がりで引く（line用）')
  .option('--shape <kind>', 'triangle|diamond|pentagon|hexagon|star|arrow（shape用）')
  .option('--point-count <n>', '星の頂点数（shape=star用）', integerValue)
  .option('--inner-ratio <0..1>', '星の内径比率（shape=star用）', numberValue)
  .option('--file <path>', '画像ファイル'));
addLayer.action(async (documentId: string, rawType: string, options) => {
  const allowed: LayerType[] = ['text', 'rectangle', 'ellipse', 'line', 'path', 'image', 'shape'];
  if (!allowed.includes(rawType as LayerType)) throw new InvalidArgumentError(`未対応type: ${rawType}`);
  const type = rawType as LayerType;
  const seed: Record<string, unknown> = {};
  for (const key of ['name', 'x', 'y', 'width', 'height', 'rotation', 'opacity', 'text', 'fill', 'stroke', 'strokeWidth', 'fontSize', 'flipY', 'pointCount', 'innerRatio']) {
    if (options[key] !== undefined) seed[key] = options[key];
  }
  const commands: EditorCommand[] = [];
  if (type === 'image') {
    if (!options.file) throw new InvalidArgumentError('imageには--fileが必要です');
    const asset = await client().uploadAsset(resolve(options.file));
    commands.push({ type: 'asset.attach', asset });
    commands.push({ type: 'layer.create', layer: createLayer('image', { ...seed, assetId: asset.id } as any) });
  } else if (type === 'shape') {
    if (!options.shape) throw new InvalidArgumentError('shapeには--shapeが必要です');
    commands.push({ type: 'layer.create', layer: createLayer('shape', { ...seed, shape: options.shape } as any) });
  } else {
    commands.push({ type: 'layer.create', layer: createLayer(type, seed as any) });
  }
  output(await mutate(documentId, commands, options));
});

const setLayer = addMutationRevision(layerCommand.command('set')
  .argument('<document>')
  .argument('<layer>')
  .option('--name <name>')
  .option('--x <px>', 'X座標', numberValue)
  .option('--y <px>', 'Y座標', numberValue)
  .option('--width <px>', '幅', numberValue)
  .option('--height <px>', '高さ', numberValue)
  .option('--rotation <deg>', '回転角', numberValue)
  .option('--opacity <0..1>', '不透明度', numberValue)
  .option('--visible <boolean>', '表示状態', booleanValue)
  .option('--locked <boolean>', 'ロック状態', booleanValue)
  .option('--text <value>')
  .option('--fill <color>')
  .option('--stroke <color>')
  .option('--stroke-width <px>', '線幅', numberValue)
  .option('--font-size <px>', 'フォントサイズ', numberValue)
  .option('--flip-y <boolean>', '線を右上がりで引く（line用）', booleanValue)
  .option('--shape <kind>', 'triangle|diamond|pentagon|hexagon|star|arrow（shape用）')
  .option('--point-count <n>', '星の頂点数（shape=star用）', integerValue)
  .option('--inner-ratio <0..1>', '星の内径比率（shape=star用）', numberValue)
  .option('--patch <file>', '追加JSON patch。-でstdin'));
setLayer.action(async (documentId, layerId, options) => {
  const patch: Record<string, unknown> = {};
  for (const key of ['name', 'x', 'y', 'width', 'height', 'rotation', 'opacity', 'visible', 'locked', 'text', 'fill', 'stroke', 'strokeWidth', 'fontSize', 'flipY', 'shape', 'pointCount', 'innerRatio']) {
    if (options[key] !== undefined) patch[key] = options[key];
  }
  if (options.patch) Object.assign(patch, JSON.parse(await readInput(options.patch)));
  if (Object.keys(patch).length === 0) throw new InvalidArgumentError('変更項目がありません');
  output(await mutate(documentId, [{ type: 'layer.patch', layerId, patch }], options));
});

addMutationRevision(layerCommand.command('duplicate').argument('<document>').argument('<layers...>').option('--offset <px>', '複製位置のオフセット', numberValue, 20))
  .action(async (documentId, layerIds: string[], options) => output(await mutate(documentId, [{
    type: 'layer.duplicate', layerIds, newIds: layerIds.map(() => randomUUID()), offset: options.offset,
  }], options)));
addMutationRevision(layerCommand.command('delete').argument('<document>').argument('<layers...>'))
  .action(async (documentId, layerIds: string[], options) => output(await mutate(documentId, [{ type: 'layer.delete', layerIds }], options)));
addMutationRevision(layerCommand.command('move')
  .argument('<document>').argument('<layers...>')
  .option('--index <index>', '背面=0の挿入位置', integerValue)
  .option('--front').option('--back').option('--forward').option('--backward'))
  .action(async (documentId, layerIds: string[], options) => {
    const envelope = await currentEnvelope(documentId);
    const order = envelope.document.pages[0]!.layerOrder;
    const current = Math.min(...layerIds.map((id) => order.indexOf(id)).filter((index) => index >= 0));
    let toIndex = options.index ?? current;
    if (options.front) toIndex = order.length;
    if (options.back) toIndex = 0;
    if (options.forward) toIndex = Math.min(order.length, current + 1);
    if (options.backward) toIndex = Math.max(0, current - 1);
    output(await mutate(documentId, [{ type: 'layer.reorder', layerIds, toIndex }], options));
  });
addMutationRevision(layerCommand.command('align')
  .argument('<document>').argument('<layers...>')
  .requiredOption('--mode <mode>')
  .option('--relative-to <target>', 'selection|canvas', 'selection'))
  .action(async (documentId, layerIds: string[], options) => output(await mutate(documentId, [{
    type: 'layer.align', layerIds, mode: options.mode as AlignmentMode, relativeTo: options.relativeTo,
  }], options)));

const historyCommand = program.command('history');
for (const direction of ['undo', 'redo'] as const) {
  addMutationRevision(historyCommand.command(direction).argument('<document>'))
    .action(async (documentId, options) => {
      const envelope = await currentEnvelope(documentId);
      output(await client().history(documentId, direction, clientId, options.ifRevision ?? envelope.revision));
    });
}

addMutationRevision(program.command('apply').argument('<document>').requiredOption('--file <path>', 'commands JSON。-でstdin'))
  .action(async (documentId, options) => {
    const parsed = JSON.parse(await readInput(options.file));
    const commands = Array.isArray(parsed) ? parsed : parsed.commands;
    if (!Array.isArray(commands)) throw new InvalidArgumentError('commands配列が必要です');
    output(await mutate(documentId, commands, options));
  });

program.command('watch').argument('<document>').option('--jsonl', '1イベント1行JSON', true).action(async (documentId) => {
  const base = globals().serverUrl.replace(/^http/, 'ws').replace(/\/$/, '');
  const socket = new WebSocket(`${base}/api/v1/documents/${documentId}/events`);
  socket.on('message', (data) => process.stdout.write(`${String(data)}\n`));
  await new Promise<void>((resolvePromise, reject) => {
    socket.once('error', reject);
    socket.once('close', () => resolvePromise());
    process.once('SIGINT', () => { socket.close(); resolvePromise(); });
  });
});

program.command('import').argument('<file>').action(async (file) => output(await client().importProject(resolve(file))));
program.command('export')
  .argument('<document>')
  .requiredOption('--format <format>', 'json|svg|png')
  .option('--scale <scale>', 'PNG倍率', numberValue, 1)
  .option('--output <path>')
  .action(async (documentId, options) => {
    if (!['json', 'svg', 'png'].includes(options.format)) throw new InvalidArgumentError('formatはjson|svg|pngです');
    const response = await fetch(`${globals().serverUrl}/api/v1/documents/${documentId}/export?format=${options.format}&scale=${options.scale}`);
    if (!response.ok) throw new CliApiError(`export failed: HTTP ${response.status}`, response.status);
    const target = resolve(options.output ?? `${documentId}.${options.format === 'json' ? 'layerstudio.json' : options.format}`);
    await writeFile(target, Buffer.from(await response.arrayBuffer()));
    output({ output: target }, (value) => value.output);
  });

async function main(): Promise<void> {
  program.exitOverride();
  try {
    await program.parseAsync(process.argv);
  } catch (error) {
    if ((error as { code?: string }).code === 'commander.helpDisplayed') return;
    if ((error as { code?: string }).code === 'commander.version') return;
    if (error instanceof CliApiError) {
      process.stderr.write(`${error.message}\n`);
      process.exitCode = error.status === 404 ? 3 : error.status === 409 ? 4 : error.status === 0 ? 5 : 2;
      return;
    }
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 2;
  }
}

await main();
