import {Composition, registerRoot} from 'remotion';
import {__PASCAL__} from './index';
import {TOTAL_FRAMES} from './timeline';

const ProjectRoot = () => (
  <Composition id="__SLUG__" component={__PASCAL__} durationInFrames={TOTAL_FRAMES} fps={__FPS__} width={__WIDTH__} height={__HEIGHT__} />
);

registerRoot(ProjectRoot);
