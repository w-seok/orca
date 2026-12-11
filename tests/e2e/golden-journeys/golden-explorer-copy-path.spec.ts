import { mkdir, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { expect } from '@stablyai/playwright-test'
import { test } from '../desktop/electron-fixtures/orca-app'
import { waitForSessionReady } from '../desktop/renderer-probes/store'
import {
  activateGoldenWorktree,
  cleanupGoldenWorktree,
  createGoldenWorktree
} from './golden-source-control'

const MARKDOWN_FILE = 'README.md'
const CLIPBOARD_SENTINEL = 'orca-explorer-copy-path-sentinel'

test.skip(
  process.platform !== 'win32' ||
    process.env.ORCA_BACKGROUND_LAUNCH !== '1' ||
    process.env.ORCA_COPY_PATH_ISOLATED !== '1',
  'Requires an isolated Windows desktop or runner and background Electron launch'
)

const baseline = process.env.ORCA_COPY_PATH_EXPECTED === 'before'

for (const previewTabsEnabled of baseline ? [true] : [true, false]) {
  test(`Explorer Copy Path and editor Find (preview tabs ${previewTabsEnabled ? 'on' : 'off'})`, async ({
    orcaPage,
    electronApp,
    testRepoPath,
    registerPostElectronShutdownCleanup
  }, testInfo) => {
    const fixture = createGoldenWorktree(testRepoPath, 'explorer-copy-path')
    registerPostElectronShutdownCleanup(async () => cleanupGoldenWorktree(testRepoPath, fixture))
    const expectedPath = path.join(fixture.worktreePath, MARKDOWN_FILE)
    const readClipboard = () => electronApp.evaluate(({ clipboard }) => clipboard.readText())
    const resetClipboard = () =>
      electronApp.evaluate(({ clipboard }, text) => clipboard.writeText(text), CLIPBOARD_SENTINEL)

    await orcaPage.setViewportSize({ width: 1200, height: 800 })
    await waitForSessionReady(orcaPage)
    await activateGoldenWorktree(orcaPage, testRepoPath, fixture.worktreePath)
    await orcaPage.evaluate(async (editorPreviewTabsEnabled) => {
      const state = window.__store?.getState()
      await state?.updateSettings({ uiLanguage: 'en', editorPreviewTabsEnabled })
      state?.setRightSidebarTab('source-control')
      state?.setRightSidebarOpen(true)
    }, previewTabsEnabled)
    await orcaPage.locator('[data-activity-item-id="explorer"]').click()

    const explorer = orcaPage.locator('[data-orca-explorer-shell]')
    const row = explorer.locator('[data-file-explorer-row]').filter({
      has: orcaPage.getByText(MARKDOWN_FILE, { exact: true })
    })
    await expect(row).toBeVisible()
    await resetClipboard()
    await row.click({ button: 'right' })
    await orcaPage.getByRole('menuitem', { name: /^Copy Path(?:\s|$)/ }).click()
    await expect.poll(readClipboard).toBe(expectedPath)

    await resetClipboard()
    await row.click()
    const editor = orcaPage.locator('.rich-markdown-editor:visible')
    await expect(editor).toContainText('Orca E2E Test Repo', { timeout: 25_000 })
    await expect(editor).toBeFocused({ timeout: 25_000 })
    const isPreview = await orcaPage.evaluate(() => {
      const state = window.__store!.getState()
      return state.getActiveTab(state.activeWorktreeId!)?.isPreview === true
    })
    expect(isPreview).toBe(previewTabsEnabled)
    await orcaPage.keyboard.press('Alt+Shift+KeyC')

    let copyFailure: unknown
    try {
      await expect.poll(readClipboard, { timeout: 3_000 }).toBe(expectedPath)
    } catch (error) {
      copyFailure = error
    }
    const clipboardText = await readClipboard()
    await mkdir(testInfo.outputDir, { recursive: true })
    await writeFile(
      testInfo.outputPath('windows-clipboard.json'),
      JSON.stringify(
        {
          platform: process.platform,
          architecture: process.arch,
          osVersion: os.version(),
          input: 'Playwright virtual keyboard',
          previewTabsEnabled,
          expectedPath,
          clipboard: clipboardText
        },
        null,
        2
      )
    )

    await orcaPage.keyboard.press('Control+f')
    const find = orcaPage.getByRole('textbox', { name: 'Find in rich markdown editor' })
    await expect(find).toBeFocused()
    const windowHandle = await electronApp.browserWindow(orcaPage)
    await windowHandle.evaluate((browserWindow) => browserWindow.webContents.paste())
    await expect(find).toHaveValue(clipboardText)
    await orcaPage.screenshot({ path: testInfo.outputPath('windows-copy-path-in-find.png') })
    if (baseline) {
      expect(copyFailure).toBeDefined()
      expect(clipboardText).toBe(CLIPBOARD_SENTINEL)
    } else if (copyFailure) {
      throw copyFailure
    }
  })
}
