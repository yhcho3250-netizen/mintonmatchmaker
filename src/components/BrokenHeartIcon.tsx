import React from 'react';

export interface BrokenHeartIconProps extends React.SVGProps<SVGSVGElement> {
  className?: string;
}

/**
 * 찢어진 하트(매칭 차단) 전용 아이콘
 * 두 반쪽 하트 사이로 선명한 지그재그 균열이 들어가 작은 크기에서도 직관적으로 식별됩니다.
 */
export const BrokenHeartIcon: React.FC<BrokenHeartIconProps> = ({
  className = 'w-4 h-4',
  style,
  ...rest
}) => {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      style={style}
      aria-hidden="true"
      {...rest}
    >
      {/* 왼쪽 찢어진 하트 반쪽 */}
      <path d="M10.8 6.4C9.5 4.3 7 3.5 4.8 4.4 2.5 5.4 1.6 8.2 2.4 10.8c1 3.3 4.3 6.2 8.2 9.4l-0.7-4.7 1.8-2.4-2.1-2.6 1.2-4.1z" />
      {/* 오른쪽 찢어진 하트 반쪽 */}
      <path d="M13.6 6.4c1.3-2.1 3.8-2.9 6-2 2.3 1 3.2 3.8 2.4 6.4-1 3.3-4.3 6.2-8.2 9.4l0.7-4.7-1.8-2.4 2.1-2.6-1.2-4.1z" />
    </svg>
  );
};
