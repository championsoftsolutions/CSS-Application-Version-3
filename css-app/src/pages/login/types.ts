/** Everything a login design needs — state and actions live in Login.tsx (one logic, three looks). */
export interface LoginApp { lable: string; label?: string; schema: string; status?: string }
export interface LoginView {
  primary: string; secondary: string
  companyTitle: string; companyDesc: string; logoPath: string; messages: string[]
  /** app_setting.json "backgroundPath" — login background image ('' = none); used by designs 1, 2, 4, 5 */
  backgroundPath: string
  licenseValid: boolean; licenseMsg: string
  apps: LoginApp[]; appsLoading: boolean; appFromUrl: string
  selectedApp: string; setSelectedApp: (v: string) => void
  username: string; setUsername: (v: string) => void
  password: string; setPassword: (v: string) => void
  showPass: boolean; setShowPass: (f: (v: boolean) => boolean) => void
  focused: string | null; setFocused: (v: string | null) => void
  loading: boolean
  captchaStep: boolean; captchaCode: string; captchaInput: string; setCaptchaInput: (v: string) => void
  captchaSeconds: number; genCaptcha: () => void; handleCaptchaVerify: () => void
  handleSubmit: (e?: React.FormEvent) => void
}

/** CSS url(...) for a background image path ('' when none). */
export const cssUrl = (path: string) => path ? `url("${path.replace(/["\\]/g, m => encodeURIComponent(m))}")` : ''