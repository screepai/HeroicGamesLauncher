/** @jest-environment jsdom */
import { act, fireEvent, render, screen } from '@testing-library/react'
import LocalLibraryWatcherHandler from '../../LocalLibraryWatcherHandler'
import { useShorekeeperTransfers } from 'frontend/state/ShorekeeperTransfers'

jest.mock('react-i18next', () => {
  const t = (_key: string, fallback: string, args?: Record<string, string>) =>
    fallback.replace(/{{(\w+)}}/g, (_, name: string) => args?.[name] ?? '')
  return { useTranslation: () => ({ t }) }
})
jest.mock('frontend/components/UI', () => {
  const component = (name: string) =>
    jest.requireActual<{ default: unknown }>('frontend/components/UI/' + name)
      .default
  return {
    Alert: component('Alert'),
    Button: component('Button'),
    ProgressBar: component('ProgressBar'),
    Stepper: component('Stepper'),
    TextInputField: component('TextInputField')
  }
})
jest.mock('frontend/state/InstallGameModal', () => ({
  useInstallGameModal: () => false
}))
let mockEnabled = true
jest.mock('frontend/hooks/useAppSetting', () => ({
  __esModule: true,
  default: (key: string, fallback: unknown) =>
    key === 'shorekeeperEnabled' ? mockEnabled : fallback
}))

const archive = (name: string) => ({
  title: name.split('.')[0],
  isArchive: true,
  folderPath: '/library/' + name
})
const upload = jest.fn<Promise<unknown>, [{ archivePath: string }]>()
const remove = jest.fn()
const cancel = jest.fn()
const drain = jest.fn()
const acknowledge = jest.fn()
let notify: () => void

beforeEach(() => {
  mockEnabled = true
  useShorekeeperTransfers.setState({ progress: {}, inFlight: {} })
  drain.mockResolvedValue([])
  upload.mockResolvedValue({ status: 'done', cleanupSignature: 'third' })
  Object.assign(window, {
    api: {
      drainLocalLibraryWatcherQueue: drain,
      acknowledgeLibraryArchives: acknowledge,
      handleLocalLibraryFolderAdded: (fn: () => void) => {
        notify = fn
        return () => undefined
      },
      onLocalLibraryArchiveExtractionProgress: () => () => undefined,
      deleteLocalLibraryArchive: remove,
      shorekeeper: { uploadArchive: upload, cancelTransfer: cancel }
    }
  })
})

it('reviews startup archives together, excluding unchecked and local-only formats', async () => {
  drain.mockResolvedValueOnce(
    ['One.7z.001', 'Two.zip', 'Three.tar'].map(archive)
  )
  render(<LocalLibraryWatcherHandler />)
  const boxes = await screen.findAllByRole('checkbox')
  expect(boxes).toHaveLength(3)
  expect((boxes[2] as HTMLInputElement).disabled).toBe(true)
  fireEvent.click(boxes[1])
  expect(upload).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('Upload & extract on Shorekeeper (1)'))
  fireEvent.click(await screen.findByText('Continue'))
  expect(upload).toHaveBeenCalledTimes(1)
  expect(upload).toHaveBeenCalledWith({
    archivePath: '/library/One.7z.001',
    extractOnServer: true,
    deleteArchive: true
  })
  expect(remove).not.toHaveBeenCalled()
  expect(await screen.findByText('/library/Two.zip')).toBeTruthy()
  fireEvent.click(screen.getByText('Skip'))
  expect(await screen.findByText('/library/Three.tar')).toBeTruthy()
  expect(screen.queryByText(/Upload & extract/)).toBeNull()
})

it('combines live arrivals, uploads serially and retains late arrivals and failures for review', async () => {
  render(<LocalLibraryWatcherHandler />)
  drain.mockResolvedValueOnce([archive('One.rar')])
  await act(() => Promise.resolve(notify()))
  expect(screen.getByText('Extract here')).toBeTruthy()
  drain.mockResolvedValueOnce(['Two.zip', 'Three.zip'].map(archive))
  await act(() => Promise.resolve(notify()))
  let resolveFirst!: (value: unknown) => void
  upload
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirst = resolve
        })
    )
    .mockResolvedValueOnce({
      status: 'error',
      error: 'Archive password is required or incorrect'
    })
  fireEvent.click(screen.getByText('Upload & extract on Shorekeeper (3)'))
  expect(upload).toHaveBeenCalledTimes(1)
  drain.mockResolvedValueOnce([archive('Late.zip')])
  await act(() => Promise.resolve(notify()))
  await act(() =>
    Promise.resolve(resolveFirst({ status: 'done', cleanupSignature: 'first' }))
  )
  expect(upload.mock.calls.map(([args]) => args.archivePath)).toEqual([
    '/library/One.rar',
    '/library/Two.zip',
    '/library/Three.zip'
  ])
  fireEvent.click(
    screen.getByText(/Delete successfully extracted local archives/)
  )
  expect(await screen.findByText('/library/Two.zip')).toBeTruthy()
  expect(screen.getByLabelText('Archive password')).toBeTruthy()
  expect(acknowledge).toHaveBeenCalledWith(['/library/One.rar'])
  expect(acknowledge).not.toHaveBeenCalledWith(['/library/Two.zip'])
  expect(remove.mock.calls).toEqual([
    ['/library/One.rar', 'first'],
    ['/library/Three.zip', 'third']
  ])
  fireEvent.click(screen.getByText('Skip'))
  expect(await screen.findByText('/library/Late.zip')).toBeTruthy()
})

it('stops the batch after cancellation and keeps unprocessed files', async () => {
  drain.mockResolvedValueOnce(['One.zip', 'Two.zip'].map(archive))
  let resolveFirst!: (value: unknown) => void
  upload.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveFirst = resolve
      })
  )
  render(<LocalLibraryWatcherHandler />)
  fireEvent.click(
    await screen.findByText('Upload & extract on Shorekeeper (2)')
  )
  act(() => {
    useShorekeeperTransfers.getState().setProgress('__shorekeeper_upload__', {
      appName: '__shorekeeper_upload__',
      gameId: '',
      title: 'One',
      currentFile: 'One.zip',
      downloadedBytes: 1,
      totalBytes: 2,
      status: 'uploading',
      percent: 50
    })
  })
  fireEvent.click(screen.getByText('Stop batch'))
  expect(cancel).toHaveBeenCalledWith('__shorekeeper_upload__')
  await act(() => Promise.resolve(resolveFirst({ status: 'cancelled' })))
  fireEvent.click(screen.getByText('Continue'))
  expect(await screen.findByText('/library/One.zip')).toBeTruthy()
  expect(upload).toHaveBeenCalledTimes(1)
  expect(remove).not.toHaveBeenCalled()
})

it('allows individual review without offering the same batch again', async () => {
  drain.mockResolvedValueOnce(['One.zip', 'Two.zip', 'Three.zip'].map(archive))
  render(<LocalLibraryWatcherHandler />)
  fireEvent.click(await screen.findByText('Review individually'))
  expect(await screen.findByText('Extract here')).toBeTruthy()
  fireEvent.click(screen.getByText('Skip'))
  expect(await screen.findByText('/library/Two.zip')).toBeTruthy()
  expect(upload).not.toHaveBeenCalled()
})

it('keeps ordinary prompts when Shorekeeper is disabled', async () => {
  mockEnabled = false
  drain.mockResolvedValueOnce(['One.zip', 'Two.zip'].map(archive))
  render(<LocalLibraryWatcherHandler />)
  expect(await screen.findByText('/library/One.zip')).toBeTruthy()
  expect(screen.queryByText(/Shorekeeper/)).toBeNull()
})
