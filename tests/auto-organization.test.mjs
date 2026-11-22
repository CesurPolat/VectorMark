import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const source = readFileSync(new URL('../src/services/autoOrganization.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText;
const context = { exports: {}, setTimeout };
vm.runInNewContext(compiled, context);
const { buildOrganizationPreview, findBestFolder, getOrganizationSources, organizationRevision } = context.exports;

const folder = (id, name, parentId = null) => ({ id, name, parentId });
const bookmark = (id, title, folderId = null) => ({ id, title, folderId });
const root = { folderId: null, selectedFolderIds: [], selectedBookmarkIds: [] };

test('selects strong title matches including subfolders and rejects ambiguity, missing vectors, and weak matches', () => {
  const candidates = [folder('1', 'Recipes'), folder('2', 'JavaScript', '1'), folder('3', 'JS')];
  const vectors = new Map([
    ['Recipes', [0, 1, 0]], ['JavaScript', [1, 0, 0]], ['JS', [0.5, 0, 0.866]],
    ['JS guide', [1, 0, 0]], ['Ambiguous', [0.866, 0, 0.5]], ['Unrelated', [0, -1, 0]]
  ]);
  assert.equal(findBestFolder('JS guide', candidates, vectors)?.id, '2');
  assert.equal(findBestFolder('Ambiguous', candidates, vectors), undefined);
  assert.equal(findBestFolder('Unrelated', candidates, vectors), undefined);
  assert.equal(findBestFolder(' ', candidates, vectors), undefined);
  assert.equal(findBestFolder('JS guide', candidates.slice(0, 1), vectors, candidates[1]), undefined);
});

test('selection overrides the open subtree and revisions track relevant edits', () => {
  const folders = [folder('1', 'Work'), folder('2', 'Frontend', '1'), folder('3', 'Recipes')];
  const bookmarks = [bookmark('4', 'React', '2'), bookmark('5', 'Food', '3')];
  const scope = { ...root, folderId: '1' };
  const inScope = getOrganizationSources(scope, folders, bookmarks);
  assert.equal(inScope.map(item => item.id).join(), '2,4');
  const selected = getOrganizationSources({ ...scope, selectedFolderIds: ['3'] }, folders, bookmarks);
  assert.equal(selected.map(item => item.id).join(), '3');
  const revision = organizationRevision(folders, inScope);
  bookmarks[1].title = 'Changed outside scope';
  assert.equal(organizationRevision(folders, getOrganizationSources(scope, folders, bookmarks)), revision);
  folders[2].name = 'New candidate label';
  assert.notEqual(organizationRevision(folders, getOrganizationSources(scope, folders, bookmarks)), revision);
});

test('proposes new folders for complete groups and reports matching and grouping progress', async () => {
  const folders = [folder('1', 'Work')];
  const scope = { ...root, folderId: '1' };
  const bookmarks = [
    bookmark('2', 'React hooks', '1'), bookmark('3', 'React effects', '1'), bookmark('4', 'Backend APIs', '1')
  ];
  const vectors = new Map([
    ['Work', [0, -1]], ['React hooks', [1, 0]], ['React effects', [0.8, 0.6]], ['Backend APIs', [0.3, 0.954]]
  ]);
  const sources = getOrganizationSources(scope, folders, bookmarks);
  const existingOnly = await buildOrganizationPreview(scope, folders, sources, vectors);
  assert.equal(existingOnly.newFolders.length, 0);
  assert.equal(existingOnly.moves.length, 0);

  const events = [];
  const preview = await buildOrganizationPreview(scope, folders, sources, vectors, true, event => {
    events.push([event.stage, event.processed, event.total]);
  });
  for (const stage of ['matching', 'grouping']) {
    const stageEvents = events.filter(event => event[0] === stage);
    assert.deepEqual(stageEvents[0], [stage, 0, 3]);
    assert.deepEqual(stageEvents.at(-1), [stage, 3, 3]);
  }
  assert.deepEqual(events.at(-1), ['preparing', undefined, undefined]);
  assert.equal(preview.newFolders.length, 1);
  assert.equal(preview.newFolders[0].parentId, '1');
  assert.equal(preview.moves.map(move => move.id).join(), '2,3');
  assert.equal(preview.moves[0].sourcePath.join('/'), 'Work');
  assert.equal(preview.moves[0].destinationPath.join('/'), 'Work/React hooks');
});

test('keeps destination paths stable and rules out moving folders into their descendants', async () => {
  const folders = [folder('1', 'Work'), folder('2', 'Cooking'), folder('3', 'Cooking tips', '2')];
  const vectors = new Map([['Work', [1, 0]], ['Cooking', [0.8, 0.6]], ['Cooking tips', [0, 1]]]);
  const preview = await buildOrganizationPreview(root, folders, getOrganizationSources(root, folders, []), vectors);
  assert.equal(preview.moves.length, 1);
  assert.equal(preview.moves[0].id, '1');
  assert.equal(preview.moves[0].destination.folderId, '2');
  const onlyCooking = { ...root, selectedFolderIds: ['2'] };
  const restricted = await buildOrganizationPreview(onlyCooking, folders, getOrganizationSources(onlyCooking, folders, []), vectors);
  assert.equal(restricted.moves[0].destination.folderId, '1');
});

test('keeps repeated titles in the group and uses their frequency when naming it', async () => {
  const bookmarks = [
    bookmark('00', 'Sourdough tips'),
    ...Array.from({ length: 256 }, (_, index) => bookmark(`1-${index}`, 'Sourdough recipes')),
    bookmark('2', 'CSS grid')
  ];
  const vectors = new Map([
    ['Sourdough tips', [1, 0, 0]], ['Sourdough recipes', [0.75, 0.66, 0]], ['CSS grid', [0, 0, 1]]
  ]);
  const preview = await buildOrganizationPreview(root, [], getOrganizationSources(root, [], bookmarks), vectors, true);
  assert.equal(preview.moves.length, 257);
  assert.equal(preview.newFolders[0]?.name, 'Sourdough recipes');
});
