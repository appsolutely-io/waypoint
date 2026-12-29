import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

it.each([
  { version: "5.0.0", semantic: false },
  { version: "5.24.9", semantic: false },
  { version: "5.25.0", semantic: true },
])(
  "gives antd $version its supported popup class prop",
  async ({ version, semantic }) => {
    const DatePicker = vi.fn(
      (_props: React.ComponentProps<typeof import("antd").DatePicker>) => null,
    );
    vi.resetModules();
    vi.doMock("antd", async (importActual) => ({
      ...(await importActual<typeof import("antd")>()),
      version,
      DatePicker,
    }));
    try {
      const { antdPrimitives } = await import("../../src/skin-antd/index");
      const OwnedDate = antdPrimitives.datePicker;
      renderToStaticMarkup(
        <OwnedDate label="Date" value="" onChange={() => {}} />,
      );
      expect(DatePicker).toHaveBeenCalledTimes(1);
      const { classNames, popupClassName } = DatePicker.mock.calls[0]![0];
      const popupClass = "wp-antd-date-popup";
      expect(classNames).toEqual(
        semantic ? { popup: { root: popupClass } } : undefined,
      );
      expect(popupClassName).toBe(semantic ? undefined : popupClass);
    } finally {
      vi.doUnmock("antd");
    }
  },
);
