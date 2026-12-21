import type { EnvironmentSpeechModel, EnvironmentSpeechStatus } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { __setClientSettingsForTests, getClientSettings } from "../../hooks/useSettings";
import { act, render } from "../../../test/render";
import { VoiceInputSetup } from "./VoiceInputSetup";

function wizard(open: boolean) {
  return (
    <VoiceInputSetup
      open={open}
      step={1}
      environmentId={null}
      status={null}
      model={null}
      language={null}
      downloading={false}
      error={null}
      onOpenChange={() => {}}
      onRetryCatalog={null}
      onDownload={() => {}}
      onCancelDownload={() => {}}
      onStartRecording={() => {}}
    />
  );
}

it.each([
  {
    name: "a saved microphone",
    settings: {
      voiceMicrophone: "",
      voiceMicrophones: [
        { kind: "device" as const, deviceId: "usb-mic-1", label: "USB Mic" },
        { kind: "default" as const },
      ],
    },
    pendingLabel: "USB Mic",
  },
] as const)(
  "keeps $name selectable before device ids are known",
  async ({ settings, pendingLabel }) => {
    const previous = getClientSettings();
    using cleanup = new DisposableStack();
    cleanup.defer(() => __setClientSettingsForTests(previous));
    __setClientSettingsForTests({ ...previous, ...settings });

    const pending = Promise.withResolvers<MediaDeviceInfo[]>();
    const mediaDevices = navigator.mediaDevices;
    using enumeration = vi
      .spyOn(mediaDevices, "enumerateDevices")
      .mockReturnValueOnce(pending.promise);

    await using _screen = await render(wizard(true));
    const picker = page.getByRole("combobox", { name: "Microphone", exact: true });
    const unplugged = page.getByText("That microphone is unplugged. Pick another one.");

    await expect.element(picker).toBeDisabled();
    await expect.element(picker).toHaveTextContent(pendingLabel);
    await expect.element(unplugged).not.toBeInTheDocument();

    await act(async () => {
      pending.resolve([
        { deviceId: "", label: "", groupId: "", kind: "audioinput" } as MediaDeviceInfo,
      ]);
    });
    await expect.element(picker).toBeEnabled();
    await expect.element(picker).toHaveTextContent(pendingLabel);
    await expect.element(unplugged).not.toBeInTheDocument();

    await picker.click();
    const savedOption = page.getByRole("option", { name: pendingLabel, exact: true });
    await expect.element(savedOption).toBeVisible();
    await expect.element(savedOption).toHaveAttribute("aria-selected", "true");
    await savedOption.click();
    await expect.element(savedOption).not.toBeInTheDocument();
    await expect.element(picker).toHaveTextContent(pendingLabel);

    enumeration.mockResolvedValueOnce([
      {
        deviceId: "usb-mic-1",
        label: "USB Mic (Live)",
        groupId: "usb",
        kind: "audioinput",
      } as MediaDeviceInfo,
    ]);
    await act(async () => {
      mediaDevices.dispatchEvent(new Event("devicechange"));
    });
    await expect.element(picker).toHaveTextContent("USB Mic (Live)");
    await expect.element(unplugged).not.toBeInTheDocument();

    enumeration.mockResolvedValueOnce([
      {
        deviceId: "built-in",
        label: "Built-in Mic",
        groupId: "built-in",
        kind: "audioinput",
      } as MediaDeviceInfo,
    ]);
    await act(async () => {
      mediaDevices.dispatchEvent(new Event("devicechange"));
    });
    await expect.element(picker).toHaveTextContent("System default");
    await expect.element(unplugged).not.toBeInTheDocument();
  },
);

function speechModel(
  id: string,
  name: string,
  megabytes: number,
  languages: readonly string[],
  errorPercent: number,
  accelerated: number,
): EnvironmentSpeechModel {
  return {
    id,
    name,
    description: "",
    size: megabytes * 1024 * 1024,
    languages,
    accuracy: 0,
    speed: 0,
    benchmark: {
      accuracy: { ru: { grade: "A", errorPercent } },
      secondsPer30s: { accelerated, cpu: accelerated * 2 },
    },
    recommended: false,
    supportsStreaming: false,
    supportsLanguageDetection: languages.length > 1,
    supportsTranslation: false,
    active: false,
    state: "downloadable",
  };
}

it("offers Whisper beside the one-language pick and reports the choice", async () => {
  const whisper = speechModel(
    "org/whisper-large-v3-turbo-gguf",
    "Whisper Large v3 Turbo",
    845,
    ["en", "ru"],
    5.93,
    9.7,
  );
  const russian = speechModel(
    "org/gigaam-v3-e2e-ctc-gguf",
    "GigaAM v3 E2E CTC",
    260,
    ["ru"],
    5.53,
    1.2,
  );
  const status: EnvironmentSpeechStatus = {
    supported: true,
    state: "missing-model",
    modelId: "org/parakeet-en",
    model: "Parakeet",
    size: 1,
    supportsStreaming: false,
    supportsTranslation: false,
    acceleration: "auto",
    benchmarkTier: "accelerated",
    modelUnloadTimeout: "min_15",
    gpuDevices: [],
  };
  const onChooseModel = vi.fn();
  await using _screen = await render(
    <VoiceInputSetup
      open
      step={0}
      environmentId={null}
      status={status}
      model={whisper}
      language="ru"
      options={[
        { kind: "multilingual", model: whisper },
        { kind: "language", model: russian },
      ]}
      onChooseModel={onChooseModel}
      downloading={false}
      error={null}
      onOpenChange={() => {}}
      onRetryCatalog={null}
      onDownload={() => {}}
      onCancelDownload={() => {}}
      onStartRecording={() => {}}
    />,
  );
  const group = page.getByRole("radiogroup", { name: "Speech model", exact: true });
  await expect.element(group).toBeVisible();
  await expect.element(page.getByRole("radio", { name: /Whisper Large v3 Turbo/ })).toBeChecked();
  expect(group.element().textContent).toContain("845 MB");
  await page.getByText("GigaAM v3 E2E CTC").click();
  expect(onChooseModel).toHaveBeenCalledExactlyOnceWith(russian.id);
});
