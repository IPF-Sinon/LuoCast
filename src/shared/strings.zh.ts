/** All user visible Chinese copy lives here. */
export const zh = {
  appName: 'PPT 放映器',
  windowTitle: (file: string) => `${file} - PPT 放映器`,

  open: {
    title: '打开演示文稿',
    dropHint: '把 PPT / PPTX / ODP / PDF 拖到这里',
    chooseFile: '选择文件',
    recent: '最近打开',
    noRecent: '暂无最近文件',
    unsupportedType: '不支持的文件类型',
    emptyFile: '文件是空的',
    tooLarge: '文件超过 200 MB，无法打开',
    notPresentation: '这不是演示文稿文件'
  },

  preview: {
    slides: '幻灯片',
    fitWindow: '适合窗口',
    startShow: '开始放映',
    startFromHere: '从当前页放映',
    page: (n: number, total: number) => `${n} / ${total}`,
    converting: '正在转换…',
    stageProbe: '正在识别格式',
    stageConvert: '正在转换',
    stageParse: '正在解析页面',
    stageDone: '完成',
    /** Shown while a large archive is being read, with real byte counts appended. */
    stageReading: (mb: string) => `正在读取文件 ${mb}`,
    /** Shown while the parser works through a large deck; it cannot report a fraction. */
    stageParsingLarge: '正在解析演示文稿，大文件需要一些时间…',
    cancel: '取消',
    cancelled: '已取消转换',
    mixedAspect: '包含不同比例的页面',
    cached: '已缓存'
  },

  playback: {
    prev: '上一页',
    next: '下一页',
    pointer: '指针',
    pen: '画笔',
    eraser: '橡皮',
    board: '白板',
    undo: '撤销',
    clear: '清空',
    endShow: '结束放映',
    endOfDeck: '已经是最后一页',
    startOfDeck: '已经是第一页',
    openLinkFailed: '无法打开链接'
  },

  /** The error card a tab shows when a file cannot be opened. */
  error: {
    title: '无法打开文件',
    openLog: '打开日志'
  },

  common: {
    ok: '确定',
    cancel: '取消',
    close: '关闭',
    settings: '设置',
    help: '帮助',
    retry: '重试',
    openLog: '打开日志',
    revealCache: '打开缓存目录'
  }
} as const